import { describe, expect, test } from "bun:test"
import type { MessageBlock, SessionMessage } from "@ellmgate-ai/sdk"
import { latestSystemPrompt, splitInputTokens, tallyCharacters, type Tally } from "./context-breakdown"

const message = (id: string, role: "user" | "assistant") => ({ id, role }) as unknown as SessionMessage
const block = (shape: Record<string, unknown>) => shape as unknown as MessageBlock
const tally = (shape: Partial<Tally>): Tally => ({ system: 0, conversation: 0, tool: 0, attachment: 0, ...shape })

describe("tallyCharacters", () => {
  test("splits characters into instructions, conversation, tool results and attachments", () => {
    const blocks: Record<string, MessageBlock[]> = {
      u1: [
        block({ type: "text", text: "hello" }),
        block({ type: "attachment", origin: { excerpt: { value: "abc" } } }),
        block({ type: "agent_mention", mention: { value: "xy" } }),
      ],
      a1: [
        block({ type: "text", text: "1234" }),
        block({ type: "reasoning", text: "12" }),
        block({ type: "tool_call", progress: { status: "succeeded", input: { a: 1 }, output: "out" } }),
        block({ type: "tool_call", progress: { status: "queued", input: {}, rawInput: "rr" } }),
        block({ type: "tool_call", progress: { status: "failed", input: {}, errorMessage: "e", failure: "error" } }),
        block({ type: "tool_call", progress: { status: "running", input: { a: 1, b: 2 } } }),
      ],
    }
    const counted = tallyCharacters({
      systemPrompt: "sys",
      messages: [message("u1", "user"), message("a1", "assistant")],
      blocksOf: (id) => blocks[id] ?? [],
    })
    expect(counted).toEqual({ system: 3, conversation: 5 + 2 + 4 + 2, tool: 16 + 3 + 2 + 1 + 32, attachment: 3 })
  })

  test("counts nothing for an empty session without instructions", () => {
    expect(tallyCharacters({ systemPrompt: undefined, messages: [], blocksOf: () => [] })).toEqual(tally({}))
  })

  test("treats attachments without an excerpt as empty", () => {
    const counted = tallyCharacters({
      systemPrompt: undefined,
      messages: [message("u1", "user")],
      blocksOf: () => [block({ type: "attachment" }), block({ type: "agent_mention" }), block({ type: "image" })],
    })
    expect(counted).toEqual(tally({}))
  })
})

describe("splitInputTokens", () => {
  test("is empty without input tokens", () => {
    expect(splitInputTokens(tally({ system: 40 }), 0)).toEqual([])
  })

  test("leaves the remainder as other when the estimate fits", () => {
    const segments = splitInputTokens(tally({ system: 40, conversation: 40, attachment: 8 }), 100)
    expect(segments.map((segment) => [segment.key, segment.tokens])).toEqual([
      ["system", 10],
      ["conversation", 10],
      ["attachment", 2],
      ["other", 78],
    ])
    expect(segments[0]?.percent).toBe("10%")
    expect(segments[0]?.width).toBe(10)
  })

  test("scales the estimate down when it exceeds the input", () => {
    const segments = splitInputTokens(tally({ system: 400, tool: 400 }), 100)
    expect(segments.map((segment) => [segment.key, segment.tokens])).toEqual([
      ["system", 50],
      ["tool", 50],
    ])
  })

  test("rounds percent labels to one decimal", () => {
    const segments = splitInputTokens(tally({ system: 4 }), 3)
    expect(segments[0]?.percent).toBe("33.3%")
  })
})

describe("latestSystemPrompt", () => {
  test("returns the most recent trimmed prompt", () => {
    expect(latestSystemPrompt([{ systemPrompt: "old" }, { systemPrompt: "  new  " }, {}])).toBe("new")
  })

  test("is undefined when blank or missing", () => {
    expect(latestSystemPrompt([{ systemPrompt: "   " }])).toBeUndefined()
    expect(latestSystemPrompt([])).toBeUndefined()
  })
})
