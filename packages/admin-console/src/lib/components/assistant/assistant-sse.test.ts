import { describe, expect, it } from "bun:test"
import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import {
  applyAssistantEvent,
  confirmUserMessage,
  createAssistantChatState,
  registerPendingUserMessage,
} from "./assistant-sse"

const SESSION = "44440000-0000-4000-8000-000000000004"
const OTHER_SESSION = "55550000-0000-4000-8000-000000000005"
const TURN = "66660000-0000-4000-8000-000000000006"
const USER_MESSAGE = "77770000-0000-4000-8000-000000000007"
const REPLY = "88880000-0000-4000-8000-000000000008"
const SUMMARY = "99990000-0000-4000-8000-000000000009"

function message(overrides: Partial<AssistantApi.Message>): AssistantApi.Message {
  return {
    id: REPLY,
    sessionId: SESSION,
    role: "assistant",
    kind: "chat",
    text: "",
    errorCode: null,
    providerId: "openai",
    modelId: "gpt-test",
    usage: null,
    finishReason: null,
    createdAt: "1970-01-01T00:00:00.001Z",
    ...overrides,
  }
}

function created(overrides: Partial<AssistantApi.Message>): AssistantApi.Event {
  return { type: "message.created", sessionId: SESSION, turnId: TURN, message: message(overrides) }
}

function appended(delta: string, messageId = REPLY): AssistantApi.Event {
  return { type: "message.text.appended", sessionId: SESSION, messageId, delta }
}

function failed(messageId: string | null): AssistantApi.Event {
  return {
    type: "session.turn.failed",
    sessionId: SESSION,
    turnId: TURN,
    messageId,
    code: "assistant_request_failed",
    message: "Assistant request failed",
  }
}

function apply(events: readonly AssistantApi.Event[], start = createAssistantChatState()) {
  return events.reduce((state, event) => applyAssistantEvent(state, event, SESSION), start)
}

describe("applyAssistantEvent", () => {
  it("replaces the optimistic user message with the server message", () => {
    const pending = registerPendingUserMessage(createAssistantChatState(), "client-1", "hello")
    const state = apply([created({ id: USER_MESSAGE, role: "user", text: "hello" })], pending)
    expect(state.messages).toEqual([{ id: USER_MESSAGE, role: "user", text: "hello" }])
    expect(state.pendingUserClientId).toBeNull()
  })

  it("does not duplicate the user message when the 202 confirms it after the event", () => {
    const pending = registerPendingUserMessage(createAssistantChatState(), "client-1", "hello")
    const fromEvent = apply([created({ id: USER_MESSAGE, role: "user", text: "hello" })], pending)
    const state = confirmUserMessage(fromEvent, "client-1", USER_MESSAGE)
    expect(state.messages).toHaveLength(1)
    expect(state.messages[0]?.id).toBe(USER_MESSAGE)
  })

  it("confirms the optimistic user message from the 202 before any event", () => {
    const pending = registerPendingUserMessage(createAssistantChatState(), "client-1", "hello")
    const confirmed = confirmUserMessage(pending, "client-1", USER_MESSAGE)
    const state = apply([created({ id: USER_MESSAGE, role: "user", text: "hello" })], confirmed)
    expect(state.messages).toEqual([{ id: USER_MESSAGE, role: "user", text: "hello" }])
  })

  it("builds the reply from text deltas and stops streaming when it completes", () => {
    const streaming = apply([created({}), appended("Hel"), appended("lo")])
    expect(streaming.messages).toEqual([{ id: REPLY, role: "assistant", text: "Hello", streaming: true }])
    const done = apply(
      [
        {
          type: "message.completed",
          sessionId: SESSION,
          messageId: REPLY,
          usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          finishReason: "stop",
        },
      ],
      streaming,
    )
    expect(done.messages[0]?.streaming).toBe(false)
  })

  it("ignores deltas for a message it has not seen created", () => {
    expect(apply([appended("orphan")]).messages).toEqual([])
  })

  it("hides compaction summaries and their text", () => {
    const state = apply([created({ id: SUMMARY, kind: "compaction", text: "summary" }), appended("more", SUMMARY)])
    expect(state.messages).toEqual([])
    expect(state.hiddenMessageIds.has(SUMMARY)).toBe(true)
  })

  it("ignores events for another session", () => {
    const event: AssistantApi.Event = {
      type: "message.created",
      sessionId: OTHER_SESSION,
      turnId: TURN,
      message: message({ sessionId: OTHER_SESSION }),
    }
    expect(applyAssistantEvent(createAssistantChatState(), event, SESSION).messages).toEqual([])
  })

  it("attaches a failure to the reply it names", () => {
    const state = apply([created({}), appended("partial"), failed(REPLY)])
    expect(state.messages).toEqual([
      { id: REPLY, role: "assistant", text: "partial", streaming: false, error: "Assistant request failed" },
    ])
  })

  it("adds an error message for a failure before any reply", () => {
    const state = apply([failed(null)])
    expect(state.messages).toEqual([{ id: TURN, role: "assistant", text: "", error: "Assistant request failed" }])
  })

  it("shows the request failure when a completed reply has no text", () => {
    const state = apply([
      created({}),
      {
        type: "message.completed",
        sessionId: SESSION,
        messageId: REPLY,
        usage: { inputTokens: 1, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        finishReason: "tool_calls",
      },
    ])
    expect(state.messages).toEqual([
      { id: REPLY, role: "assistant", text: "", streaming: false, error: "Assistant request failed" },
    ])
  })

  it("stops streaming when the turn is cancelled", () => {
    const state = apply([created({}), { type: "session.turn.cancelled", sessionId: SESSION, turnId: TURN }])
    expect(state.messages[0]?.streaming).toBe(false)
  })
})
