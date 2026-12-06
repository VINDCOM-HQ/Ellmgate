import { describe, expect, it } from "bun:test"
import { openAssistantEvents } from "./assistant-event-stream"
import { ASSISTANT_EVENTS_PATH } from "./assistant-client"

const SESSION = "11111111-0000-4000-8000-000000000001"
const TURN = "22222222-0000-4000-8000-000000000002"

function streamOf(text: string, contentType = "text/event-stream"): Response {
  return new Response(new TextEncoder().encode(text), { status: 200, headers: { "content-type": contentType } })
}

const finished = JSON.stringify({ type: "session.turn.finished", sessionId: SESSION, turnId: TURN })

describe("openAssistantEvents", () => {
  it("reads the stream through the console fetch with an SSE Accept header and dispatches typed events", async () => {
    const calls: { path: string; headers: Headers }[] = []
    const events: string[] = []
    let resyncs = 0
    let stream: ReturnType<typeof openAssistantEvents> | null = null
    stream = openAssistantEvents(
      {
        fetch: async (path, init) => {
          calls.push({ path, headers: new Headers(init?.headers) })
          return streamOf(
            `retry: 5000\n\nid: 1\nevent: session.turn.finished\ndata: ${finished}\n\nid: 2\nevent: stream.resync_required\ndata: {}\n\nevent: unknown.kind\ndata: {}\n\n`,
          )
        },
        wait: async () => {
          stream?.close()
        },
      },
      { onEvent: (event) => events.push(event.type), onResync: () => resyncs++ },
    )
    await stream.done
    expect(calls[0]?.path).toBe(ASSISTANT_EVENTS_PATH)
    expect(calls[0]?.headers.get("accept")).toBe("text/event-stream")
    expect(events).toEqual(["session.turn.finished"])
    expect(resyncs).toBe(1)
  })

  it("treats a stream end as an error and reconnects with the last event id", async () => {
    const lastIds: (string | null)[] = []
    const waits: number[] = []
    let stream: ReturnType<typeof openAssistantEvents> | null = null
    stream = openAssistantEvents(
      {
        fetch: async (_path, init) => {
          lastIds.push(new Headers(init?.headers).get("last-event-id"))
          return streamOf(`id: ${lastIds.length}\nevent: session.turn.finished\ndata: ${finished}\n\n`)
        },
        wait: async (ms) => {
          waits.push(ms)
          if (waits.length === 2) stream?.close()
        },
      },
      { onEvent: () => undefined, onResync: () => undefined },
    )
    await stream.done
    expect(lastIds).toEqual([null, "1"])
    expect(waits).toEqual([5000, 5000])
  })

  it("refuses a reply that is not an event stream and backs off", async () => {
    const waits: number[] = []
    const events: string[] = []
    let stream: ReturnType<typeof openAssistantEvents> | null = null
    stream = openAssistantEvents(
      {
        fetch: async () => streamOf(`data: ${finished}\n\n`, "application/json"),
        wait: async (ms) => {
          waits.push(ms)
          if (waits.length === 3) stream?.close()
        },
      },
      { onEvent: (event) => events.push(event.type), onResync: () => undefined },
    )
    await stream.done
    expect(events).toEqual([])
    expect(waits).toEqual([5000, 10000, 20000])
  })
})
