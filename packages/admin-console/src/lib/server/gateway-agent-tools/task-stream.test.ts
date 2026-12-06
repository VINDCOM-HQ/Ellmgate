import { describe, expect, it } from "bun:test"
import { createSseParser, type SseMessage } from "@ellmgate-ai/util/sse"
import {
  TASK_FAILED_EVENT,
  TASK_FINISHED_EVENT,
  TASK_OUTPUT_APPENDED_EVENT,
  taskEventStream,
  wantsEventStream,
} from "./task-stream"

function requestAccepting(accept: string | null): Request {
  const headers = accept === null ? undefined : { accept }
  return new Request("http://localhost/internal/v1/gateway/users/u/agent-tools/calls", { method: "POST", headers })
}

async function messagesOf(response: Response): Promise<SseMessage[]> {
  const parser = createSseParser()
  return [...parser.push(await response.text()), ...parser.finish()]
}

describe("wantsEventStream", () => {
  it("selects the stream only when Accept names text/event-stream", () => {
    expect(wantsEventStream(requestAccepting("text/event-stream"))).toBe(true)
    expect(wantsEventStream(requestAccepting("application/json, Text/Event-Stream;q=0.5"))).toBe(true)
    expect(wantsEventStream(requestAccepting("application/json"))).toBe(false)
    expect(wantsEventStream(requestAccepting("text/event-stream;q=0"))).toBe(false)
    expect(wantsEventStream(requestAccepting("*/*"))).toBe(false)
    expect(wantsEventStream(requestAccepting(null))).toBe(false)
  })
})

describe("taskEventStream", () => {
  it("opens with retry, numbers every frame and ends with task.finished", async () => {
    const response = taskEventStream(async (onChunk) => {
      onChunk("first ")
      onChunk("")
      onChunk("second")
      return "first second"
    })
    expect(response.headers.get("content-type")).toBe("text/event-stream")
    const text = await response.clone().text()
    expect(text.startsWith("retry: 5000\n\n")).toBe(true)
    expect(await messagesOf(response)).toEqual([
      { event: TASK_OUTPUT_APPENDED_EVENT, data: '{"content":"first "}', id: "1" },
      { event: TASK_OUTPUT_APPENDED_EVENT, data: '{"content":"second"}', id: "2" },
      { event: TASK_FINISHED_EVENT, data: '{"output":"first second"}', id: "3" },
    ])
  })

  it("reports a failure as task.failed with fixed text and never as an error event", async () => {
    const response = taskEventStream(async () => {
      throw new Error("model unavailable")
    })
    const text = await response.clone().text()
    expect(text).not.toContain("event: error")
    expect(await messagesOf(response)).toEqual([
      { event: TASK_FAILED_EVENT, data: '{"message":"Sub-agent task failed"}', id: "1" },
    ])
  })

  it("uses a fixed message when the failure is not an Error", async () => {
    const response = taskEventStream(async () => {
      throw "boom"
    })
    expect(await messagesOf(response)).toEqual([
      { event: TASK_FAILED_EVENT, data: '{"message":"Sub-agent task failed"}', id: "1" },
    ])
  })

  it("sends keepalive comments while the task runs", async () => {
    let release: (value: string) => void = () => {}
    const response = taskEventStream(
      () =>
        new Promise<string>((resolve) => {
          release = resolve
        }),
      5,
    )
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ""
    while (!text.includes(": keepalive")) {
      const next = await reader.read()
      if (next.done) break
      text += decoder.decode(next.value, { stream: true })
    }
    release("done")
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      text += decoder.decode(next.value, { stream: true })
    }
    expect(text).toContain(": keepalive\n\n")
    expect(text).toContain(`event: ${TASK_FINISHED_EVENT}`)
  })
})
