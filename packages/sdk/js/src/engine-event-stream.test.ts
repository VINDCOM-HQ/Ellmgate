import { describe, expect, it } from "bun:test"
import { SseStreamError } from "@ellmgate-ai/util/sse"
import { connectEngine } from "./engine-client.js"
import { EngineEventStreamRefused, createSseClient, type ServerSentEventsOptions } from "./engine-event-stream.js"
import type { EventFrame } from "./generated/types.gen.js"
import { createFakeEngine } from "./testing/fake-engine.js"

const URL_ALL = "http://127.0.0.1:4096/api/v1/events/all"
const OPENED: EventFrame = { event: "stream.opened", workspace: null, data: { apiRevision: 1 } }
const EXPIRED: EventFrame = {
  event: "sign_in.expired",
  workspace: null,
  data: { code: "session_expired", reason: "idle" },
}

function frame(value: EventFrame, id: number, newline = "\n"): string {
  return [`id: ${id}`, `event: ${value.event}`, `data: ${JSON.stringify(value)}`, "", ""].join(newline)
}

function eventStream(chunks: readonly string[], status = 200, contentType = "text/event-stream"): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, { status, headers: { "content-type": contentType } })
}

type Recorded = { readonly requests: Request[]; readonly fetch: typeof fetch }

function recordingFetch(replies: ReadonlyArray<() => Response | Promise<Response>>): Recorded {
  const requests: Request[] = []
  const send = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init)
    requests.push(request)
    const reply = replies[requests.length - 1]
    if (!reply) throw new Error("unexpected request")
    return reply()
  }
  return { requests, fetch: Object.assign(send, fetch) }
}

function open(options: Partial<ServerSentEventsOptions> & Pick<ServerSentEventsOptions, "fetch">) {
  return createSseClient({ url: URL_ALL, method: "GET", ...options })
}

async function collect(stream: AsyncGenerator<EventFrame, void, unknown>): Promise<EventFrame[]> {
  const frames: EventFrame[] = []
  for await (const value of stream) frames.push(value)
  return frames
}

describe("engine event stream", () => {
  it("reads WHATWG frames through the shared parser and stops at the terminal frame", async () => {
    const recorded = recordingFetch([
      () =>
        eventStream([
          "retry: 5000\r\n\r\n",
          frame(OPENED, 1, "\r\n"),
          ": keepalive\n\n",
          frame(EXPIRED, 2).slice(0, 10),
          frame(EXPIRED, 2).slice(10),
          frame(OPENED, 3),
        ]),
    ])
    const seen: string[] = []
    const { stream } = open({ fetch: recorded.fetch, onSseEvent: (event) => seen.push(`${event.id}:${event.event}`) })
    expect(await collect(stream)).toEqual([OPENED, EXPIRED])
    expect(seen).toEqual(["1:stream.opened", "2:sign_in.expired"])
    expect(recorded.requests).toHaveLength(1)
    expect(recorded.requests[0]?.headers.get("accept")).toBe("text/event-stream")
    expect(recorded.requests[0]?.headers.get("last-event-id")).toBeNull()
  })

  it("keeps a data value that starts with spaces after the single separator space", async () => {
    const text = `event: stream.opened\ndata:  ${JSON.stringify(OPENED)}\n\n`
    const recorded = recordingFetch([() => eventStream([text, frame(EXPIRED, 2)])])
    expect(await collect(open({ fetch: recorded.fetch }).stream)).toEqual([OPENED, EXPIRED])
  })

  it("skips frames that are not a typed engine event or whose name disagrees with the body", async () => {
    const recorded = recordingFetch([
      () =>
        eventStream([
          "event: stream.opened\ndata: not json\n\n",
          `event: session.unknown\ndata: ${JSON.stringify({ ...OPENED, event: "session.unknown" })}\n\n`,
          `event: sign_in.expired\ndata: ${JSON.stringify(OPENED)}\n\n`,
          frame(OPENED, 4),
          frame(EXPIRED, 5),
        ]),
    ])
    expect(await collect(open({ fetch: recorded.fetch }).stream)).toEqual([OPENED, EXPIRED])
  })

  it("fails a stream that ends without its terminal frame", async () => {
    const recorded = recordingFetch([() => eventStream([frame(OPENED, 1), "event: stream.opened\ndata: {"])])
    const errors: unknown[] = []
    const { stream } = open({ fetch: recorded.fetch, onSseError: (error) => errors.push(error) })
    expect((await stream.next()).value).toEqual(OPENED)
    const failure = await stream.next().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(SseStreamError)
    expect(failure).toMatchObject({ code: "ended_without_terminal" })
    expect(errors).toEqual([failure])
    expect(recorded.requests).toHaveLength(1)
  })

  it("refuses a reply that is not labelled as an event stream without sniffing its body", async () => {
    const recorded = recordingFetch([() => eventStream([frame(OPENED, 1)], 200, "application/json")])
    const failure = await open({ fetch: recorded.fetch })
      .stream.next()
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: "not_event_stream" })
  })

  it("surfaces an engine refusal with its house error body and does not retry it", async () => {
    const error = { code: "sign_in_required", message: "Sign in to Ellmgate", status: 401 }
    const recorded = recordingFetch([() => Response.json({ error }, { status: 401 })])
    const failure = await open({ fetch: recorded.fetch, sseMaxRetryAttempts: 3 })
      .stream.next()
      .catch((reason: unknown) => reason)
    expect(failure).toBeInstanceOf(EngineEventStreamRefused)
    expect(failure).toMatchObject({ status: 401, error })
    expect(recorded.requests).toHaveLength(1)
  })

  it("retries a network failure while opening with capped backoff and then streams", async () => {
    const waits: number[] = []
    const offline = () => Promise.reject(new TypeError("Failed to fetch"))
    const recorded = recordingFetch([offline, offline, () => eventStream([frame(EXPIRED, 1)])])
    const errors: unknown[] = []
    const { stream } = open({
      fetch: recorded.fetch,
      sseDefaultRetryDelay: 400,
      sseMaxRetryDelay: 500,
      sseMaxRetryAttempts: 3,
      sseSleepFn: async (ms) => {
        waits.push(ms)
      },
      onSseError: (failure) => errors.push(failure),
    })
    expect(await collect(stream)).toEqual([EXPIRED])
    expect(waits).toEqual([400, 500])
    expect(errors).toHaveLength(2)
  })

  it("gives up opening after the allowed attempts with the last network failure", async () => {
    const offline = () => Promise.reject(new TypeError("Failed to fetch"))
    const recorded = recordingFetch([offline, offline])
    const { stream } = open({ fetch: recorded.fetch, sseMaxRetryAttempts: 2, sseSleepFn: async () => undefined })
    const failure = await stream.next().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(TypeError)
    expect(recorded.requests).toHaveLength(2)
  })

  it("ends quietly when the caller aborts", async () => {
    const controller = new AbortController()
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(encoder.encode(frame(OPENED, 1)))
      },
    })
    const recorded = recordingFetch([() => new Response(body, { headers: { "content-type": "text/event-stream" } })])
    const { stream } = open({ fetch: recorded.fetch, signal: controller.signal })
    expect((await stream.next()).value).toEqual(OPENED)
    controller.abort()
    expect(await stream.next()).toEqual({ done: true, value: undefined })
  })

  it("runs the client request interceptors on the stream request", async () => {
    const engine = createFakeEngine()
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: "/home/dev/projects/atlas" })
    const { stream } = await api.streamAllEvents()
    expect((await stream.next()).value).toMatchObject({ event: "message.block.changed" })
    const [request] = engine.received()
    expect(request?.operationId).toBe("streamAllEvents")
    expect(request?.headers["accept"]).toBe("text/event-stream")
    expect(request?.headers["x-ellmgate-workspace"]).toBe("%2Fhome%2Fdev%2Fprojects%2Fatlas")
  })
})
