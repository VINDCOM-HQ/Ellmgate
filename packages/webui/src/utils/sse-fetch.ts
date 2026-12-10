import { createSseParser, isEventStream, SseStreamError, type SseMessage } from "@ellmgate-ai/util/sse"
import { redactionNoticeFrom } from "./dlp-notice"
import { budgetWarningFrom, type BudgetNotice } from "./budget-notice"
import { attachmentsOmittedFrom } from "./attachment-notice"
import { toolsUnavailableFrom } from "./tools-unavailable-notice"
import { isValidTraceparent, newTraceparent } from "./traceparent"
import { CONTEXT_OVERFLOW_CODE, isContextOverflowCode } from "./context-governance"
import { QuotaExceededError, isQuotaExceededCode, quotaLimitFrom } from "./quota-error"
import { AccountSuspendedError, isAccountSuspendedCode } from "./account-suspended"
import { GatewayFailureError, failureForResponseCode } from "./gateway-failure"
import { REQUEST_ID_HEADER, refusalForCode } from "./gateway-refusal"

export type SseEvent = SseMessage

export type FetchSseOptions = {
  terminalEvents: readonly string[]
  onRedactionNotice?: (count: number) => void
  onBudgetWarning?: (notice: BudgetNotice) => void
  onAttachmentsOmitted?: (count: number) => void
  onToolsUnavailable?: () => void
  onRequestId?: (requestId: string | null) => void
  idleTimeoutMs?: number
  maxBufferBytes?: number
  responseTimeoutMs?: number
  frameIdleTimeoutMs?: number
}

const DEFAULT_IDLE_TIMEOUT_MS = 60_000
const DEFAULT_MAX_BUFFER = 1_048_576
const DEFAULT_RESPONSE_TIMEOUT_MS = 330_000
const DEFAULT_FRAME_IDLE_TIMEOUT_MS = 330_000

async function fetchWithResponseTimeout(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  connection: AbortController,
  timeoutMs: number,
): Promise<Response> {
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    connection.abort()
  }, timeoutMs)
  try {
    return await fetch(url, { ...init, signal: connection.signal })
  } catch (error) {
    if (signal.aborted) throw error
    if (timedOut) throw new GatewayFailureError("gateway_no_response")
    throw new GatewayFailureError("gateway_unreachable")
  } finally {
    clearTimeout(timer)
  }
}

async function refusalOf(response: Response): Promise<Error> {
  const code = response.headers.get("x-ellmgate-error-code")
  if (code === "mandatory_retrieval_unavailable") {
    return new Error("Organizational memory is unavailable for this turn.")
  }
  if (isContextOverflowCode(code)) return new Error(CONTEXT_OVERFLOW_CODE)
  if (isAccountSuspendedCode(code)) {
    await response.body?.cancel().catch(() => undefined)
    return new AccountSuspendedError()
  }
  if (isQuotaExceededCode(code)) {
    return new QuotaExceededError(quotaLimitFrom(await response.json().catch(() => null)))
  }
  const refusal = refusalForCode(code, response.headers.get(REQUEST_ID_HEADER))
  if (refusal) {
    await response.body?.cancel().catch(() => undefined)
    return refusal
  }
  return failureForResponseCode(code) ?? new Error(`sse_http_${response.status}`)
}

function parsedOrRefused(parse: () => SseMessage[]): SseMessage[] {
  try {
    return parse()
  } catch (error) {
    if (error instanceof SseStreamError) throw new GatewayFailureError("gateway_protocol")
    throw error
  }
}

export async function fetchSse(
  url: string,
  init: RequestInit,
  onEvent: (evt: SseEvent) => void,
  signal: AbortSignal,
  options: FetchSseOptions,
): Promise<void> {
  const headers = new Headers(init.headers)
  if (!headers.has("accept")) headers.set("accept", "text/event-stream")
  if (!isValidTraceparent(headers.get("traceparent") ?? "")) headers.set("traceparent", newTraceparent())

  const connection = new AbortController()
  const closeConnection = () => connection.abort()
  if (signal.aborted) connection.abort()
  else signal.addEventListener("abort", closeConnection, { once: true })
  let response: Response
  try {
    response = await fetchWithResponseTimeout(
      url,
      { ...init, headers },
      signal,
      connection,
      options.responseTimeoutMs ?? DEFAULT_RESPONSE_TIMEOUT_MS,
    )
  } catch (error) {
    signal.removeEventListener("abort", closeConnection)
    throw error
  }
  try {
    options.onRequestId?.(response.headers.get(REQUEST_ID_HEADER))
    if (!response.ok) throw await refusalOf(response)
    const redactions = redactionNoticeFrom(response.headers)
    if (redactions !== null) options.onRedactionNotice?.(redactions)
    const budgetWarning = budgetWarningFrom(response.headers)
    if (budgetWarning !== null) options.onBudgetWarning?.(budgetWarning)
    const omitted = attachmentsOmittedFrom(response.headers)
    if (omitted !== null) options.onAttachmentsOmitted?.(omitted)
    if (toolsUnavailableFrom(response.headers)) options.onToolsUnavailable?.()
    if (!response.body) throw new Error("sse_no_body")
    if (!isEventStream(response.headers.get("content-type"))) throw new GatewayFailureError("gateway_protocol")
    await consumeEvents(response.body, onEvent, signal, options)
  } finally {
    signal.removeEventListener("abort", closeConnection)
    connection.abort()
  }
}

async function consumeEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (evt: SseEvent) => void,
  signal: AbortSignal,
  options: FetchSseOptions,
): Promise<void> {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const frameIdleTimeoutMs = options.frameIdleTimeoutMs ?? DEFAULT_FRAME_IDLE_TIMEOUT_MS
  const maxBuffer = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER
  const terminal = new Set(options.terminalEvents)

  const reader = body.getReader()
  const parser = createSseParser({ maxLineLength: maxBuffer, maxEventLength: maxBuffer })

  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let frameTimer: ReturnType<typeof setTimeout> | null = null
  let stalled = false
  let finished = false
  const idleController = new AbortController()
  const armFrameDeadline = () => {
    if (frameTimer) clearTimeout(frameTimer)
    frameTimer = setTimeout(() => {
      stalled = true
      idleController.abort()
    }, frameIdleTimeoutMs)
  }
  const cleanupIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }
  const armIdle = () => {
    cleanupIdle()
    idleTimer = setTimeout(() => idleController.abort(), idleTimeoutMs)
  }
  const deliver = (messages: readonly SseMessage[]) => {
    for (const message of messages) {
      if (finished) return
      armFrameDeadline()
      onEvent(message)
      finished = terminal.has(message.event)
    }
  }

  const onSignalAbort = () => idleController.abort()
  if (signal.aborted) idleController.abort()
  else signal.addEventListener("abort", onSignalAbort, { once: true })

  try {
    armFrameDeadline()
    while (!finished) {
      armIdle()
      const readPromise = reader.read().catch((error: unknown) => {
        if (signal.aborted || idleController.signal.aborted) throw error
        throw new GatewayFailureError("gateway_unreachable")
      })
      const { value, done } = await Promise.race([
        readPromise,
        new Promise<never>((_, reject) => {
          idleController.signal.addEventListener(
            "abort",
            () => {
              if (signal.aborted) reject(new Error("sse_cancelled"))
              else if (stalled) reject(new GatewayFailureError("gateway_stalled"))
              else reject(new Error("sse_idle_timeout"))
            },
            { once: true },
          )
        }),
      ])
      cleanupIdle()
      if (done) break
      deliver(parsedOrRefused(() => parser.pushBytes(value)))
    }
    if (!finished) deliver(parsedOrRefused(() => parser.finish()))
    if (!finished) throw new GatewayFailureError("gateway_truncated")
  } finally {
    cleanupIdle()
    if (frameTimer) clearTimeout(frameTimer)
    signal.removeEventListener("abort", onSignalAbort)
    try {
      reader.releaseLock()
    } catch {}
  }
}
