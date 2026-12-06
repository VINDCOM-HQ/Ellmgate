import {
  SSE_CONTENT_TYPE,
  SSE_RETRY_MS,
  SseStreamError,
  createSseParser,
  isEventStream,
  type SseMessage,
} from "@ellmgate-ai/util/sse"
import { engineErrorOf, parseEngineJson, type EngineErrorBody } from "./engine-http.js"
import type { EventFrame } from "./generated/types.gen.js"
import { zEventFrame } from "./generated/zod.gen.js"

const TERMINAL_EVENT: EventFrame["event"] = "sign_in.expired"
const DEFAULT_OPEN_ATTEMPTS = 3
const DEFAULT_LONGEST_RETRY_MS = 30_000
const MAX_REFUSAL_BYTES = 64 * 1024

type StreamFrame<TData> = TData extends Record<string, unknown> ? TData[keyof TData] : TData

export type StreamEvent = {
  readonly data: EventFrame
  readonly event: string
  readonly id: string
}

export type ServerSentEventsOptions<_TData = unknown> = Omit<RequestInit, "method"> & {
  readonly url: string
  readonly method?: string
  readonly fetch?: typeof fetch
  readonly onRequest?: (url: string, init: RequestInit) => Promise<Request>
  readonly onSseError?: (error: unknown) => void
  readonly onSseEvent?: (event: StreamEvent) => void
  readonly serializedBody?: RequestInit["body"]
  readonly sseDefaultRetryDelay?: number
  readonly sseMaxRetryAttempts?: number
  readonly sseMaxRetryDelay?: number
  readonly sseSleepFn?: (ms: number) => Promise<void>
}

export type ServerSentEventsResult<TData = unknown> = {
  readonly stream: AsyncGenerator<StreamFrame<TData>, void, unknown>
}

type EngineEventReplies = { readonly 200: EventFrame }

export class EngineEventStreamRefused extends Error {
  readonly status: number
  readonly error: EngineErrorBody | null

  constructor(status: number, error: EngineErrorBody | null) {
    super(`engine_events_http_${status}`)
    this.name = "EngineEventStreamRefused"
    this.status = status
    this.error = error
  }
}

type OpenPolicy = {
  readonly attempts: number
  readonly firstWaitMs: number
  readonly longestWaitMs: number
  readonly sleep: (ms: number) => Promise<void>
}

const wait = (ms: number) => new Promise<void>((wake) => setTimeout(wake, ms))

function openPolicy(options: ServerSentEventsOptions): OpenPolicy {
  return {
    attempts: Math.max(1, options.sseMaxRetryAttempts ?? DEFAULT_OPEN_ATTEMPTS),
    firstWaitMs: options.sseDefaultRetryDelay ?? SSE_RETRY_MS,
    longestWaitMs: options.sseMaxRetryDelay ?? DEFAULT_LONGEST_RETRY_MS,
    sleep: options.sseSleepFn ?? wait,
  }
}

function streamRequestInit(options: ServerSentEventsOptions): RequestInit {
  const {
    url: _url,
    fetch: _fetch,
    onRequest: _onRequest,
    onSseError: _onSseError,
    onSseEvent: _onSseEvent,
    serializedBody,
    sseDefaultRetryDelay: _first,
    sseMaxRetryAttempts: _attempts,
    sseMaxRetryDelay: _longest,
    sseSleepFn: _sleep,
    ...init
  } = options
  const headers = new Headers(init.headers)
  headers.set("accept", SSE_CONTENT_TYPE)
  return { redirect: "follow", ...init, body: serializedBody, headers }
}

async function refusalOf(response: Response): Promise<EngineEventStreamRefused> {
  const text = await response.text().catch(() => "")
  const body = text.length > MAX_REFUSAL_BYTES ? undefined : parseEngineJson(text)
  return new EngineEventStreamRefused(response.status, engineErrorOf(response.status, body))
}

async function send(options: ServerSentEventsOptions): Promise<Response> {
  const init = streamRequestInit(options)
  const request = options.onRequest ? await options.onRequest(options.url, init) : new Request(options.url, init)
  const transport = options.fetch ?? globalThis.fetch
  return transport(request)
}

async function openStream(options: ServerSentEventsOptions): Promise<ReadableStream<Uint8Array>> {
  const policy = openPolicy(options)
  for (let attempt = 1; ; attempt++) {
    const reply = await send(options).then(
      (response) => ({ response }),
      (failure: unknown) => ({ failure }),
    )
    if ("response" in reply) {
      const { response } = reply
      if (!response.ok) throw await refusalOf(response)
      if (!isEventStream(response.headers.get("content-type"))) {
        await response.body?.cancel().catch(() => undefined)
        throw new SseStreamError("not_event_stream")
      }
      if (response.body === null) throw new SseStreamError("stream_failed")
      return response.body
    }
    if (options.signal?.aborted || attempt >= policy.attempts) throw reply.failure
    options.onSseError?.(reply.failure)
    await policy.sleep(Math.min(policy.firstWaitMs * 2 ** (attempt - 1), policy.longestWaitMs))
  }
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function frameOf(message: SseMessage): EventFrame | undefined {
  const parsed = zEventFrame.safeParse(jsonOf(message.data))
  if (!parsed.success || parsed.data.event !== message.event) return undefined
  return parsed.data
}

async function* readFrames(
  body: ReadableStream<Uint8Array>,
  options: ServerSentEventsOptions,
): AsyncGenerator<EventFrame, void, unknown> {
  const parser = createSseParser()
  const reader = body.getReader()
  const cancel = () => void reader.cancel().catch(() => undefined)
  options.signal?.addEventListener("abort", cancel, { once: true })
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      for (const message of parser.pushBytes(next.value)) {
        if (options.signal?.aborted) return
        const frame = frameOf(message)
        if (!frame) continue
        options.onSseEvent?.({ data: frame, event: message.event, id: message.id })
        yield frame
        if (frame.event === TERMINAL_EVENT) return
      }
    }
    if (options.signal?.aborted) return
    throw new SseStreamError("ended_without_terminal")
  } finally {
    options.signal?.removeEventListener("abort", cancel)
    cancel()
  }
}

async function* engineEvents(options: ServerSentEventsOptions): AsyncGenerator<EventFrame, void, unknown> {
  try {
    if (options.signal?.aborted) return
    yield* readFrames(await openStream(options), options)
  } catch (failure) {
    if (options.signal?.aborted) return
    options.onSseError?.(failure)
    throw failure
  }
}

export function createSseClient(options: ServerSentEventsOptions): ServerSentEventsResult<EngineEventReplies> {
  return { stream: engineEvents(options) }
}
