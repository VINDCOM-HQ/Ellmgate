import { describe, expect, it } from "bun:test"
import { readCappedText } from "./capped-body"

function streamed(parts: readonly string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      parts.forEach((part) => controller.enqueue(encoder.encode(part)))
      controller.close()
    },
  })
  return new Response(body)
}

describe("readCappedText", () => {
  it("reads a body that fits", async () => {
    expect(await readCappedText(streamed(['{"a":', "1}"]), 16)).toBe('{"a":1}')
  })

  it("answers null as soon as the body passes the cap", async () => {
    expect(await readCappedText(streamed(["12345", "67890"]), 8)).toBeNull()
  })

  it("answers an empty string for a reply without a body", async () => {
    expect(await readCappedText(new Response(null, { status: 204 }), 8)).toBe("")
  })
})
