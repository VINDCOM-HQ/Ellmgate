import type { RequestEvent } from "@sveltejs/kit"
import {
  SSE_CONTENT_TYPE,
  SSE_KEEPALIVE_FRAME,
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_RESYNC_REQUIRED_EVENT,
  SSE_RETRY_MS,
  encodeSseEvent,
  encodeSseRetry,
} from "@ellmgate-ai/util/sse"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireAssistantCaller } from "#lib/server/assistant-route.ts"
import { subscribeAssistantEvents, type AssistantAudience, type AssistantEvent } from "#lib/server/assistant-events.ts"

const UNAVAILABLE_RETRY_AFTER_SECONDS = 5

const STREAM_HEADERS = {
  "Content-Type": SSE_CONTENT_TYPE,
  "Cache-Control": "no-store",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const

type StreamOptions = {
  readonly audience: AssistantAudience
  readonly sessionId: string | undefined
  readonly resumed: boolean
  readonly signal: AbortSignal
}

type EventSink = { readonly write: (chunk: string) => void; readonly close: () => void }

function openSink(): { stream: ReadableStream<Uint8Array>; sink: EventSink } {
  const encoder = new TextEncoder()
  const state: { controller: ReadableStreamDefaultController<Uint8Array> | null; closed: boolean } = {
    controller: null,
    closed: false,
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      state.controller = controller
    },
    cancel() {
      state.closed = true
    },
  })
  const sink: EventSink = {
    write: (chunk) => {
      if (state.closed || !state.controller) return
      try {
        state.controller.enqueue(encoder.encode(chunk))
      } catch {
        state.closed = true
      }
    },
    close: () => {
      if (state.closed || !state.controller) return
      state.closed = true
      try {
        state.controller.close()
      } catch {
        return
      }
    },
  }
  return { stream, sink }
}

function counter(): () => string {
  const position = { last: 0 }
  return () => {
    position.last += 1
    return String(position.last)
  }
}

function matches(event: AssistantEvent, sessionId: string | undefined): boolean {
  return sessionId === undefined || event.sessionId === sessionId
}

async function assistantEventStream(options: StreamOptions): Promise<ReadableStream<Uint8Array>> {
  const { stream, sink } = openSink()
  const nextId = counter()
  const unsubscribe = await subscribeAssistantEvents(options.audience, (event) => {
    if (!matches(event, options.sessionId)) return
    sink.write(encodeSseEvent({ event: event.type, id: nextId(), data: JSON.stringify(event) }))
  })
  if (!unsubscribe) {
    throw new ApiError(503, "Live assistant events are unavailable right now", "service_unavailable", {
      retryAfterSeconds: UNAVAILABLE_RETRY_AFTER_SECONDS,
    })
  }
  sink.write(encodeSseRetry(SSE_RETRY_MS))
  if (options.resumed) {
    sink.write(encodeSseEvent({ event: SSE_RESYNC_REQUIRED_EVENT, id: nextId(), data: "{}" }))
  }
  const keepalive = setInterval(() => sink.write(SSE_KEEPALIVE_FRAME), SSE_KEEPALIVE_INTERVAL_MS)
  const close = () => {
    unsubscribe()
    clearInterval(keepalive)
    sink.close()
  }
  if (options.signal.aborted) close()
  else options.signal.addEventListener("abort", close, { once: true })
  return stream
}

export const GET = async ({ request }: RequestEvent) => {
  try {
    const { auth, userId } = await requireAssistantCaller(request)
    const query = parseInput(AssistantApi.EventsQuery, Object.fromEntries(new URL(request.url).searchParams))
    const stream = await assistantEventStream({
      audience: { tenantId: auth.tenantId, userId },
      sessionId: query.sessionId,
      resumed: request.headers.has("last-event-id"),
      signal: request.signal,
    })
    return new Response(stream, { headers: STREAM_HEADERS })
  } catch (e) {
    return handleError(e)
  }
}
