import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import {
  SSE_CONTENT_TYPE,
  SSE_RESYNC_REQUIRED_EVENT,
  SSE_RETRY_MS,
  SseStreamError,
  assertEventStream,
  readSseStream,
  type SseMessage,
} from "@ellmgate-ai/util/sse"
import type { ConsoleFetch } from "#lib/console-fetch.ts"
import { ASSISTANT_EVENTS_PATH, parseAssistantEvent } from "./assistant-client"

const MAX_RETRY_MS = 60_000
const EVENT_TYPES: ReadonlySet<string> = new Set(AssistantApi.EVENT_TYPES)

export interface AssistantEventHandlers {
  readonly onEvent: (event: AssistantApi.Event) => void
  readonly onResync: () => void
}

export interface AssistantEventStreamDeps {
  readonly fetch: ConsoleFetch
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>
}

export interface AssistantEventStream {
  readonly close: () => void
  readonly done: Promise<void>
}

function dispatch(message: SseMessage, handlers: AssistantEventHandlers): void {
  if (message.event === SSE_RESYNC_REQUIRED_EVENT) {
    handlers.onResync()
    return
  }
  if (!EVENT_TYPES.has(message.event)) return
  const event = parseAssistantEvent(message.data)
  if (event) handlers.onEvent(event)
}

interface StreamProgress {
  lastEventId: string
  delivered: boolean
}

async function readOnce(
  deps: AssistantEventStreamDeps,
  handlers: AssistantEventHandlers,
  signal: AbortSignal,
  progress: StreamProgress,
): Promise<void> {
  const headers: Record<string, string> = { Accept: SSE_CONTENT_TYPE }
  if (progress.lastEventId) headers["Last-Event-ID"] = progress.lastEventId
  const response = await deps.fetch(ASSISTANT_EVENTS_PATH, { headers, signal })
  if (!response.ok || !response.body) throw new SseStreamError("stream_failed")
  assertEventStream(response)
  await readSseStream(response.body, (message) => {
    progress.delivered = true
    if (message.id) progress.lastEventId = message.id
    dispatch(message, handlers)
  })
  if (!signal.aborted) throw new SseStreamError("ended_without_terminal")
}

export function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

export function openAssistantEvents(
  deps: AssistantEventStreamDeps,
  handlers: AssistantEventHandlers,
): AssistantEventStream {
  const controller = new AbortController()
  const run = async (): Promise<void> => {
    const progress: StreamProgress = { lastEventId: "", delivered: false }
    let delay = SSE_RETRY_MS
    while (!controller.signal.aborted) {
      progress.delivered = false
      try {
        await readOnce(deps, handlers, controller.signal, progress)
      } catch {
        if (controller.signal.aborted) return
        if (progress.delivered) delay = SSE_RETRY_MS
        await deps.wait(delay, controller.signal)
        delay = Math.min(delay * 2, MAX_RETRY_MS)
      }
    }
  }
  return { close: () => controller.abort(), done: run() }
}
