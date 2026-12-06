import { describe, expect, test } from "bun:test"
import { assistantFinishReason } from "./assistant-finish-reason"

describe("assistantFinishReason", () => {
  test.each([
    ["stop", "stop"],
    ["length", "length"],
    ["tool-calls", "tool_calls"],
    ["content-filter", "content_filter"],
    ["error", "error"],
    ["cancelled", "cancelled"],
    ["tool_calls", "tool_calls"],
    ["other", "stop"],
    ["unknown", "stop"],
  ])("maps %p to the closed code %p", (raw, expected) => {
    expect(assistantFinishReason(raw)).toBe(expected as ReturnType<typeof assistantFinishReason>)
  })

  test("refuses a value outside the provider vocabulary", () => {
    expect(() => assistantFinishReason("max_tokens_exceeded_somehow")).toThrow()
    expect(() => assistantFinishReason("__proto__")).toThrow()
  })
})
