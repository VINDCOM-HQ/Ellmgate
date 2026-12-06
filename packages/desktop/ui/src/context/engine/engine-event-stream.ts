import { REQUEST_ID_HEADER, engineHeaders, uuidV7, type EventFrame } from "@ellmgate-ai/sdk"
import { zEventFrame } from "@ellmgate-ai/sdk/engine-zod"
import {
  SSE_CONTENT_TYPE,
  SseStreamError,
  assertEventStream,
  createSseParser,
  type SseMessage,
} from "@ellmgate-ai/util/sse"

export const ALL_EVENTS_PATH = "/api/v1/events/all"

const TRAILING_SLASHES = /\/+$/

export type EngineEventStreamOptions = {
  readonly baseUrl: string
  readonly fetch: typeof fetch
  readonly signal: AbortSignal
  readonly onOpen?: () => void
}

export class EngineEventStreamRefused extends Error {
  readonly status: number

  constructor(status: number) {
    super(`engine_events_http_${status}`)
    this.name = "EngineEventStreamRefused"
    this.status = status
  }
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function frameOf(message: SseMessage): EventFrame | undefined {
  const parsed = zEventFrame.safeParse(parsedJson(message.data))
  if (!parsed.success || parsed.data.event !== message.event) return undefined
  return parsed.data
}

function requestHeaders(): Headers {
  const headers = new Headers(engineHeaders({}))
  headers.set("accept", SSE_CONTENT_TYPE)
  headers.set(REQUEST_ID_HEADER, uuidV7())
  return headers
}

async function openStream(options: EngineEventStreamOptions): Promise<ReadableStream<Uint8Array>> {
  const url = `${options.baseUrl.replace(TRAILING_SLASHES, "")}${ALL_EVENTS_PATH}`
  const response = await options.fetch(url, { method: "GET", headers: requestHeaders(), signal: options.signal })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new EngineEventStreamRefused(response.status)
  }
  assertEventStream(response)
  if (response.body === null) throw new SseStreamError("stream_failed")
  return response.body
}

export async function* streamEngineEvents(options: EngineEventStreamOptions): AsyncGenerator<EventFrame> {
  const body = await openStream(options)
  options.onOpen?.()
  const parser = createSseParser()
  const reader = body.getReader()
  const cancel = () => void reader.cancel().catch(() => undefined)
  options.signal.addEventListener("abort", cancel, { once: true })
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      for (const message of parser.pushBytes(next.value)) {
        if (options.signal.aborted) return
        const frame = frameOf(message)
        if (frame) yield frame
      }
    }
    for (const message of parser.finish()) {
      const frame = frameOf(message)
      if (frame) yield frame
    }
  } finally {
    options.signal.removeEventListener("abort", cancel)
    cancel()
  }
}
