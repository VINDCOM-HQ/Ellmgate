import { describe, expect, test } from "bun:test"
import type { MessageBlock, SessionMessage } from "@ellmgate-ai/sdk"
import { latestSystemPrompt, roleCounts, splitInputTokens, tallyCharacters } from "./context-breakdown"

const message = (id: string, role: "user" | "assistant") => ({ id, role }) as unknown as SessionMessage
const block = (shape: Record<string, unknown>) => shape as unknown as MessageBlock

describe("tallyCharacters", () => {
  test("attributes characters to each role", () => {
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
      ],
    }
    const tally = tallyCharacters({
      systemPrompt: "sys",
      messages: [message("u1", "user"), message("a1", "assistant")],
      blocksOf: (id) => blocks[id] ?? [],
    })
    expect(tally).toEqual({ system: 3, user: 10, assistant: 6, tool: 16 + 3 + 2 + 1 })
  })
})

describe("splitInputTokens", () => {
  test("is empty without input tokens", () => {
    expect(splitInputTokens({ system: 40, user: 0, assistant: 0, tool: 0 }, 0)).toEqual([])
  })

  test("leaves the remainder as other when the estimate fits", () => {
    const segments = splitInputTokens({ system: 40, user: 40, assistant: 0, tool: 0 }, 100)
    expect(segments.map((segment) => [segment.key, segment.tokens])).toEqual([
      ["system", 10],
      ["user", 10],
      ["other", 80],
    ])
    expect(segments[0]?.percent).toBe("10%")
    expect(segments[0]?.width).toBe(10)
  })

  test("scales the estimate down when it exceeds the input", () => {
    const segments = splitInputTokens({ system: 400, user: 400, assistant: 0, tool: 0 }, 100)
    expect(segments.map((segment) => [segment.key, segment.tokens])).toEqual([
      ["system", 50],
      ["user", 50],
    ])
  })

  test("rounds percent labels to one decimal", () => {
    const segments = splitInputTokens({ system: 4, user: 0, assistant: 0, tool: 0 }, 3)
    expect(segments[0]?.percent).toBe("33.3%")
  })
})

describe("roleCounts", () => {
  test("counts messages by role", () => {
    expect(roleCounts([message("a", "user"), message("b", "assistant"), message("c", "user")])).toEqual({
      all: 3,
      user: 2,
      assistant: 1,
    })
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
