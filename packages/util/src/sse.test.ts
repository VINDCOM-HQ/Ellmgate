import { describe, expect, it } from "bun:test"
import {
  SSE_KEEPALIVE_FRAME,
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_RETRY_MS,
  SseStreamError,
  createSseParser,
  encodeSseEvent,
  encodeSseRetry,
  isEventStream,
  readSseStream,
  type SseMessage,
} from "./sse"

function parseAll(chunks: readonly string[]): SseMessage[] {
  const parser = createSseParser()
  return [...chunks.flatMap((chunk) => parser.push(chunk)), ...parser.finish()]
}

const message = (event: string, data: string, id = ""): SseMessage => ({ event, data, id })

function bodyOf(chunks: readonly (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk)
      controller.close()
    },
  })
}

describe("createSseParser", () => {
  it("treats LF, CRLF and CR as line endings", () => {
    const expected = [message("a", "1")]
    expect(parseAll(["event: a\ndata: 1\n\n"])).toEqual(expected)
    expect(parseAll(["event: a\r\ndata: 1\r\n\r\n"])).toEqual(expected)
    expect(parseAll(["event: a\rdata: 1\r\r"])).toEqual(expected)
  })

  it("joins a CRLF split across chunks into one line ending", () => {
    expect(parseAll(["data: 1\r", "\n\r", "\ndata: 2\n\n"])).toEqual([message("message", "1"), message("message", "2")])
  })

  it("reads an empty or missing event name as message", () => {
    expect(parseAll(["event:\ndata: x\n\ndata: y\n\n"])).toEqual([message("message", "x"), message("message", "y")])
  })

  it("dispatches only frames that carry data", () => {
    expect(parseAll(["event: a\n\nid: 7\n\n: keepalive\n\nretry: 10\n\n"])).toEqual([])
  })

  it("joins data lines with a line feed and strips one leading space", () => {
    expect(parseAll(["data:one\ndata:  two\ndata\n\n"])).toEqual([message("message", "one\n two\n")])
  })

  it("carries the last event id across frames until it is replaced", () => {
    expect(parseAll(["id: 1\ndata: a\n\ndata: b\n\nid\ndata: c\n\n"])).toEqual([
      message("message", "a", "1"),
      message("message", "b", "1"),
      message("message", "c", ""),
    ])
  })

  it("ignores an id containing a null", () => {
    expect(parseAll(["id: 1\n\nid: 2\0\ndata: a\n\n"])).toEqual([message("message", "a", "1")])
  })

  it("takes retry only from ASCII digits", () => {
    const parser = createSseParser()
    parser.push("retry: 5000\n\nretry: 12a\n\n")
    expect(parser.retryMs()).toBe(5000)
  })

  it("skips a leading byte order mark", () => {
    expect(parseAll(["﻿data: a\n\n"])).toEqual([message("message", "a")])
  })

  it("discards an unterminated frame at the end of the stream", () => {
    expect(parseAll(["data: a\n\ndata: partial\n"])).toEqual([message("message", "a")])
    expect(parseAll(["data: a\n\ndata: no line end"])).toEqual([message("message", "a")])
  })

  it("ignores comments and unknown fields", () => {
    expect(parseAll([": hi\nfoo: bar\nevent: x\ndata: 1\n\n"])).toEqual([message("x", "1")])
  })

  it("applies the line cap after complete lines are drained", () => {
    const parser = createSseParser({ maxLineLength: 16, maxEventLength: 1024 })
    expect(parser.push("data: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\n")).toHaveLength(4)
    expect(() => parser.push("data: 0123456789abcdef")).toThrow(SseStreamError)
  })

  it("refuses an event over the data cap", () => {
    const parser = createSseParser({ maxLineLength: 64, maxEventLength: 8 })
    expect(() => parser.push("data: 12345\ndata: 67890\n\n")).toThrow(SseStreamError)
  })

  it("refuses input after a failure", () => {
    const parser = createSseParser({ maxLineLength: 4, maxEventLength: 8 })
    expect(() => parser.push("data: toolong")).toThrow(SseStreamError)
    expect(() => parser.push("\n\n")).toThrow(SseStreamError)
  })
})

describe("isEventStream", () => {
  it("matches the media type essence only", () => {
    expect(isEventStream("text/event-stream")).toBe(true)
    expect(isEventStream("Text/Event-Stream; charset=utf-8")).toBe(true)
    expect(isEventStream("application/json")).toBe(false)
    expect(isEventStream("text/event-streams")).toBe(false)
    expect(isEventStream(null)).toBe(false)
  })
})

describe("encodeSseEvent", () => {
  it("writes id, event and data lines that parse back unchanged", () => {
    const frame = encodeSseEvent({ event: "config.changed", id: "42", data: '{"a":1}' })
    expect(frame).toBe('id: 42\nevent: config.changed\ndata: {"a":1}\n\n')
    expect(parseAll([frame])).toEqual([message("config.changed", '{"a":1}', "42")])
  })

  it("splits multi-line data into data lines", () => {
    expect(encodeSseEvent({ event: "x", id: "1", data: "a\nb\r\nc\rd" })).toBe(
      "id: 1\nevent: x\ndata: a\ndata: b\ndata: c\ndata: d\n\n",
    )
  })

  it("refuses a line break in the event name or id", () => {
    expect(() => encodeSseEvent({ event: "a\nb", id: "1", data: "{}" })).toThrow()
    expect(() => encodeSseEvent({ event: "a", id: "1\r", data: "{}" })).toThrow()
    expect(() => encodeSseEvent({ event: "", id: "1", data: "{}" })).toThrow()
  })

  it("uses the house keepalive and retry", () => {
    expect(SSE_KEEPALIVE_FRAME).toBe(": keepalive\n\n")
    expect(SSE_KEEPALIVE_INTERVAL_MS).toBe(15_000)
    expect(encodeSseRetry(SSE_RETRY_MS)).toBe("retry: 5000\n\n")
  })
})

describe("readSseStream", () => {
  it("decodes UTF-8 split across chunks and dispatches each message", async () => {
    const bytes = new TextEncoder().encode("data: café \u{1F600}\n\n")
    const seen: SseMessage[] = []
    await readSseStream(bodyOf([bytes.slice(0, 10), bytes.slice(10)]), (next) => {
      seen.push(next)
    })
    expect(seen).toEqual([message("message", "café \u{1F600}")])
  })

  it("drops the unterminated tail at end of stream", async () => {
    const seen: SseMessage[] = []
    await readSseStream(bodyOf(["data: a\n\ndata: cut"]), (next) => {
      seen.push(next)
    })
    expect(seen).toEqual([message("message", "a")])
  })

  it("stops reading when the handler asks to stop", async () => {
    const seen: SseMessage[] = []
    await readSseStream(bodyOf(["data: a\n\ndata: b\n\n"]), (next) => {
      seen.push(next)
      return "stop"
    })
    expect(seen).toEqual([message("message", "a")])
  })
})
