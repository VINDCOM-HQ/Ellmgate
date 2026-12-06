import { describe, expect, test } from "bun:test"
import type { MessageBlock, SessionMessage } from "@ellmgate-ai/sdk"
import {
  activityBlock,
  compactionTokenTotal,
  repliesAfter,
  shellCommandBlock,
  splitReasoning,
  userMessageIndex,
  visibleTurnBlocks,
} from "./turn-model"

const user = (id: string) => ({ id, role: "user" }) as SessionMessage
const reply = (id: string, parentId: string, extra: Record<string, unknown> = {}) =>
  ({ id, role: "assistant", parentId, ...extra }) as SessionMessage
const block = (fields: Record<string, unknown>) => fields as MessageBlock

describe("message lookup", () => {
  const messages = [user("a1"), reply("a2", "a1"), reply("a3", "a1"), user("b1"), reply("b2", "b1")]

  test("finds user messages only", () => {
    expect(userMessageIndex(messages, "a1")).toBe(0)
    expect(userMessageIndex(messages, "a2")).toBe(-1)
    expect(userMessageIndex(messages, "missing")).toBe(-1)
  })

  test("collects replies until the next user message", () => {
    expect(repliesAfter(messages, 0).map((message) => message.id)).toEqual(["a2", "a3"])
    expect(repliesAfter(messages, 3).map((message) => message.id)).toEqual(["b2"])
  })
})

describe("shellCommandBlock", () => {
  test("detects a synthetic prompt answered by one bash call", () => {
    const bash = block({ id: "p", type: "tool_call", toolName: "bash" })
    const replies = [reply("r", "u")] as never[]
    expect(shellCommandBlock([block({ type: "text", synthetic: true })], replies, () => [bash]) === bash).toBe(true)
    expect(shellCommandBlock([block({ type: "text", synthetic: false })], replies, () => [bash])).toBeUndefined()
  })
})

describe("activityBlock", () => {
  test("returns the newest block of the newest reply", () => {
    const blocks: Record<string, MessageBlock[]> = {
      r1: [block({ type: "tool_call", toolName: "grep" })],
      r2: [block({ type: "tool_call", toolName: "task" }), block({ type: "tool_call", toolName: "read" })],
    }
    const found = activityBlock([reply("r1", "u"), reply("r2", "u")] as never[], (id) => blocks[id] ?? [])
    expect(found).toEqual(block({ type: "tool_call", toolName: "read" }))
  })
})

describe("compactionTokenTotal", () => {
  test("uses the newest non-summary reply with output", () => {
    const usage = (inputTokens: number, outputTokens: number) => ({
      inputTokens,
      outputTokens,
      reasoningTokens: 0,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
    })
    const messages = [
      reply("a", "u", { usage: usage(10, 5) }),
      reply("b", "u", { usage: usage(20, 0) }),
      reply("c", "u", { isSummary: true, usage: usage(99, 9) }),
    ]
    expect(compactionTokenTotal(messages)).toBe(12)
  })
})

describe("visibleTurnBlocks", () => {
  test("drops the response block and pending tool calls", () => {
    const blocks = [
      block({ id: "t", type: "text" }),
      block({ id: "x", type: "tool_call", callId: "c1" }),
      block({ id: "y", type: "tool_call", callId: "c2" }),
    ]
    const shown = visibleTurnBlocks(blocks, {
      hideBlockId: "t",
      messageId: "m",
      hiddenCalls: [{ messageId: "m", callId: "c1" }],
    })
    expect(shown.map((item) => item.id)).toEqual(["y"])
  })
})

describe("splitReasoning", () => {
  test("separates non-empty reasoning into its own segments", () => {
    const blocks = [
      block({ id: "1", type: "text" }),
      block({ id: "2", type: "reasoning", text: "think" }),
      block({ id: "3", type: "reasoning", text: "  " }),
      block({ id: "4", type: "tool_call" }),
    ]
    const segments = splitReasoning(blocks, true)
    expect(segments.map((segment) => segment.reasoning?.id ?? segment.blocks.map((item) => item.id).join())).toEqual([
      "1",
      "2",
      "4",
    ])
    expect(splitReasoning(blocks, false)).toHaveLength(1)
  })
})
