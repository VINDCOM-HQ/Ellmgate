import { describe, expect, it } from "bun:test"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { hydrateChatState, latestPromptTokens } from "./assistant-sse"

const SESSION = "44440000-0000-4000-8000-000000000004"

function message(id: string, overrides: Partial<AssistantApi.Message>): AssistantApi.Message {
  return {
    id,
    sessionId: SESSION,
    role: "assistant",
    kind: "chat",
    text: "",
    errorCode: null,
    providerId: null,
    modelId: null,
    usage: null,
    finishReason: null,
    createdAt: "1970-01-01T00:00:00.001Z",
    ...overrides,
  }
}

function usage(inputTokens: number) {
  return { inputTokens, outputTokens: 5, reasoningTokens: 0, cacheReadTokens: 2, cacheWriteTokens: 1 }
}

describe("hydrateChatState", () => {
  it("rebuilds visible user and assistant messages", () => {
    const state = hydrateChatState([
      message("u1", { role: "user", text: "Summarize usage trends" }),
      message("a1", { text: "Usage is steady week over week." }),
    ])
    expect(state.messages).toEqual([
      { id: "u1", role: "user", text: "Summarize usage trends", streaming: false },
      { id: "a1", role: "assistant", text: "Usage is steady week over week.", streaming: false },
    ])
  })

  it("hides compaction summaries", () => {
    const state = hydrateChatState([
      message("u1", { role: "user", text: "Hello" }),
      message("c1", { kind: "compaction", text: "hidden summary" }),
      message("a1", { text: "Visible reply" }),
    ])
    expect(state.messages.map((entry) => entry.id)).toEqual(["u1", "a1"])
    expect(state.hiddenMessageIds.has("c1")).toBe(true)
  })

  it("shows the request failure when a stored reply ended without text", () => {
    const state = hydrateChatState([message("a1", { finishReason: "tool_calls" })])
    expect(state.messages[0]?.error).toBe("Assistant request failed")
  })

  it("shows its own text for the failure code of a failed reply", () => {
    const state = hydrateChatState([message("a1", { errorCode: "assistant_request_failed" })])
    expect(state.messages[0]?.error).toBe("Assistant request failed")
  })

  it("names the context policy when the reply overflowed with auto compaction off", () => {
    const state = hydrateChatState([message("a1", { errorCode: "context_length_exceeded_auto_compaction_off" })])
    expect(state.messages[0]?.error).toBe(AssistantApi.failureText("context_length_exceeded_auto_compaction_off"))
    expect(state.messages[0]?.error).not.toBe(AssistantApi.failureText("context_length_exceeded"))
  })
})

describe("latestPromptTokens", () => {
  it("reads the prompt tokens of the latest assistant message with usage", () => {
    expect(
      latestPromptTokens([
        message("a1", { usage: usage(10) }),
        message("u1", { role: "user" }),
        message("a2", { usage: usage(40) }),
        message("a3", { usage: { ...usage(0), cacheReadTokens: 0, cacheWriteTokens: 0 }, finishReason: "error" }),
      ]),
    ).toBe(43)
  })

  it("is zero for a conversation without usage", () => {
    expect(latestPromptTokens([message("u1", { role: "user" })])).toBe(0)
  })
})
