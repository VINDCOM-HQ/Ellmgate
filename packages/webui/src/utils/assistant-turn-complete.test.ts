import { describe, expect, it } from "bun:test"
import type { ThreadAssistantMessage, ThreadUserMessage } from "@/types/chat-thread"
import { assistantTurnCompleteForWebui } from "./assistant-turn-complete"

function assistant(partial: Partial<ThreadAssistantMessage> = {}): ThreadAssistantMessage {
  return {
    id: "a",
    sessionId: "s",
    role: "assistant",
    time: { created: 0 },
    parentId: "u1",
    modelId: "m",
    providerId: "p",
    tokens: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    ...partial,
  }
}

describe("assistantTurnCompleteForWebui", () => {
  it("is false while tool loop is active", () => {
    expect(assistantTurnCompleteForWebui(assistant({ finish: "tool-calls" }))).toBe(false)
  })

  it("is false for unknown finish", () => {
    expect(assistantTurnCompleteForWebui(assistant({ finish: "unknown" }))).toBe(false)
  })

  it("is true for a terminal finish reason", () => {
    expect(assistantTurnCompleteForWebui(assistant({ finish: "stop" }))).toBe(true)
  })

  it("is true when the message has an error", () => {
    expect(assistantTurnCompleteForWebui(assistant({ error: { message: "x" } }))).toBe(true)
  })

  it("is false when finish is not yet set", () => {
    expect(assistantTurnCompleteForWebui(assistant())).toBe(false)
  })

  it("is false for a user message", () => {
    const user: ThreadUserMessage = {
      id: "u",
      sessionId: "s",
      role: "user",
      time: { created: 0 },
      agent: "",
      model: { providerId: "p", modelId: "m" },
    }
    expect(assistantTurnCompleteForWebui(user)).toBe(false)
  })
})
