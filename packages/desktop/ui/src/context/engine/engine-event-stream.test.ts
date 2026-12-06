import { describe, expect, test } from "bun:test"
import { CLIENT_HEADER, REQUEST_ID_HEADER, isUuidV7, type EventFrame } from "@ellmgate-ai/sdk"
import { SseStreamError } from "@ellmgate-ai/util/sse"
import { ALL_EVENTS_PATH, streamEngineEvents } from "./engine-event-stream"

const BASE_URL = "http://127.0.0.1:4096"

const OPENED = { event: "stream.opened", workspace: null, data: { apiRevision: 1 } }
const RESYNC = { event: "stream.resync_required", workspace: null, data: {} }

function frameText(id: number, frame: { event: string }, newline = "\n"): string {
  return [`id: ${id}`, `event: ${frame.event}`, `data: ${JSON.stringify(frame)}`, "", ""].join(newline)
}

function bodyOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)))
      controller.close()
    },
  })
}

type Recorded = { readonly requests: Request[]; readonly fetch: typeof fetch }

function engineReplying(response: () => Response): Recorded {
  const requests: Request[] = []
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init))
    return response()
  }
  return { requests, fetch: Object.assign(send, { preconnect: fetch.preconnect }) }
}

function eventStream(chunks: readonly string[], contentType = "text/event-stream"): Response {
  return new Response(bodyOf(chunks), { status: 200, headers: { "content-type": contentType } })
}

async function collect(stream: AsyncIterable<EventFrame>): Promise<EventFrame[]> {
  const frames: EventFrame[] = []
  for await (const frame of stream) frames.push(frame)
  return frames
}

describe("streamEngineEvents", () => {
  test("opens the engine-wide stream with the handshake headers and reads its frames", async () => {
    const engine = engineReplying(() => eventStream(["retry: 5000\n\n", frameText(1, OPENED), ": keepalive\n\n"]))
    const opened: string[] = []
    const frames = await collect(
      streamEngineEvents({
        baseUrl: `${BASE_URL}/`,
        fetch: engine.fetch,
        signal: new AbortController().signal,
        onOpen: () => opened.push("open"),
      }),
    )
    expect(frames).toEqual([OPENED as EventFrame])
    expect(opened).toEqual(["open"])
    const request = engine.requests[0]
    expect(request?.method).toBe("GET")
    expect(request?.url).toBe(`${BASE_URL}${ALL_EVENTS_PATH}`)
    expect(request?.headers.get("accept")).toBe("text/event-stream")
    expect(request?.headers.get(CLIENT_HEADER)).toBeTruthy()
    expect(isUuidV7(request?.headers.get(REQUEST_ID_HEADER) ?? "")).toBe(true)
  })

  test("follows the WHATWG framing rules for CRLF, split chunks and an unterminated tail", async () => {
    const whole = frameText(1, OPENED, "\r\n")
    const engine = engineReplying(() =>
      eventStream([whole.slice(0, 7), whole.slice(7, 40), whole.slice(40), frameText(2, RESYNC).trimEnd()]),
    )
    const frames = await collect(
      streamEngineEvents({ baseUrl: BASE_URL, fetch: engine.fetch, signal: new AbortController().signal }),
    )
    expect(frames).toEqual([OPENED as EventFrame])
  })

  test("refuses a reply that is not an event stream before reading it", async () => {
    const engine = engineReplying(() => eventStream([frameText(1, OPENED)], "application/json"))
    const opened: string[] = []
    const reading = collect(
      streamEngineEvents({
        baseUrl: BASE_URL,
        fetch: engine.fetch,
        signal: new AbortController().signal,
        onOpen: () => opened.push("open"),
      }),
    )
    await expect(reading).rejects.toBeInstanceOf(SseStreamError)
    expect(opened).toEqual([])
  })

  test("refuses a reply that is not a success", async () => {
    const engine = engineReplying(
      () => new Response("{}", { status: 401, headers: { "content-type": "text/event-stream" } }),
    )
    const reading = collect(
      streamEngineEvents({ baseUrl: BASE_URL, fetch: engine.fetch, signal: new AbortController().signal }),
    )
    await expect(reading).rejects.toThrow()
  })

  test("drops a frame that fails the schema or whose event line disagrees with its data", async () => {
    const mislabelled = `event: stream.resync_required\ndata: ${JSON.stringify(OPENED)}\n\n`
    const malformed = `event: stream.opened\ndata: {"event":"stream.opened"}\n\n`
    const engine = engineReplying(() =>
      eventStream([mislabelled, malformed, "data: not json\n\n", frameText(3, RESYNC)]),
    )
    const frames = await collect(
      streamEngineEvents({ baseUrl: BASE_URL, fetch: engine.fetch, signal: new AbortController().signal }),
    )
    expect(frames).toEqual([RESYNC as EventFrame])
  })

  test("stops reading once the caller aborts", async () => {
    const stop = new AbortController()
    const engine = engineReplying(() => eventStream([frameText(1, OPENED), frameText(2, RESYNC)]))
    const frames: EventFrame[] = []
    for await (const frame of streamEngineEvents({ baseUrl: BASE_URL, fetch: engine.fetch, signal: stop.signal })) {
      frames.push(frame)
      stop.abort()
    }
    expect(frames).toEqual([OPENED as EventFrame])
  })
})
