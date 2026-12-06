import { describe, expect, it } from "bun:test"
import { assistantText } from "./transcript"

describe("assistantText", () => {
  it("joins only the text blocks written by the assistant", () => {
    const text = assistantText([
      { role: "user", blocks: [{ type: "text", text: "question" }] },
      {
        role: "assistant",
        blocks: [{ type: "reasoning", text: "thinking" }, { type: "text", text: "first" }, { type: "tool_call" }],
      },
      { role: "assistant", blocks: [{ type: "text", text: "second" }] },
    ])
    expect(text).toBe("first\nsecond")
  })

  it("is empty when the assistant has not replied", () => {
    expect(assistantText([])).toBe("")
    expect(assistantText([{ role: "user", blocks: [{ type: "text", text: "hi" }] }])).toBe("")
    expect(assistantText([{ role: "assistant" }])).toBe("")
  })
})
