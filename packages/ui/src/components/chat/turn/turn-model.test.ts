import { describe, expect, test } from "bun:test"
import type { MessageBlock, ReplyMessage, SessionMessage } from "@ellmgate-ai/sdk"
import {
  activityBlock,
  compactionTokenTotal,
  repliesAfter,
  shellCommandBlock,
  latestResponse,
  turnThinking,
  userMessageIndex,
  visibleTurnBlocks,
} from "./turn-model"

const user = (id: string) => ({ id, role: "user" }) as SessionMessage
const reply = (id: string, parentId: string, extra: Record<string, unknown> = {}) =>
  ({ id, role: "assistant", parentId, ...extra }) as ReplyMessage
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

describe("the visible assistant reply", () => {
  const messages = [reply("a", "user", { agent: "Review" }), reply("b", "user", { agent: "Build" })]
  const blocks: Record<string, MessageBlock[]> = {
    a: [
      block({ type: "reasoning", text: "First update" }),
      block({ id: "answer", type: "text", text: "The reply" }),
    ],
    b: [
      block({ type: "reasoning", text: " " }),
      block({ type: "reasoning", text: "Second update" }),
      block({ type: "text", text: "internal text", ignored: true }),
      block({ type: "text", text: "generated", synthetic: true }),
      block({ type: "text", text: " " }),
    ],
  }

  test("keeps the responding persona with its visible text", () => {
    const selected = latestResponse(messages, (id) => blocks[id])
    expect(selected?.agent).toBe("Review")
    expect(selected?.block.id).toBe("answer")
    expect(latestResponse([reply("a", "user")], (id) => blocks[id])?.agent).toBeUndefined()
  })

  test("keeps the thinking text in order and outside tool steps", () => {
    expect(turnThinking(messages, (id) => blocks[id])).toBe("First update\n\nSecond update")
    expect(visibleTurnBlocks(blocks.a, { messageId: "a", hideBlockId: "answer", hiddenCalls: [] })).toEqual([])
  })
})
