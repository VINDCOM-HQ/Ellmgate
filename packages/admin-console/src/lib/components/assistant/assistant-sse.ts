import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"

export type AssistantChatMessage = {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  readonly streaming?: boolean
  readonly error?: string
}

export type AssistantChatState = {
  readonly messages: readonly AssistantChatMessage[]
  readonly pendingUserClientId: string | null
  readonly hiddenMessageIds: ReadonlySet<string>
}

export function createAssistantChatState(): AssistantChatState {
  return { messages: [], pendingUserClientId: null, hiddenMessageIds: new Set() }
}

function withMessage(
  state: AssistantChatState,
  id: string,
  update: (message: AssistantChatMessage) => AssistantChatMessage,
): AssistantChatState {
  if (!state.messages.some((message) => message.id === id)) return state
  return { ...state, messages: state.messages.map((message) => (message.id === id ? update(message) : message)) }
}

export function registerPendingUserMessage(
  state: AssistantChatState,
  clientMessageId: string,
  text: string,
): AssistantChatState {
  return {
    ...state,
    pendingUserClientId: clientMessageId,
    messages: [...state.messages, { id: clientMessageId, role: "user", text }],
  }
}

export function confirmUserMessage(
  state: AssistantChatState,
  clientMessageId: string,
  userMessageId: string,
): AssistantChatState {
  if (state.pendingUserClientId !== clientMessageId) return state
  return {
    ...withMessage(state, clientMessageId, (message) => ({ ...message, id: userMessageId })),
    pendingUserClientId: null,
  }
}

export function appendErrorMessage(state: AssistantChatState, id: string, error: string): AssistantChatState {
  return {
    ...state,
    pendingUserClientId: null,
    messages: [...state.messages, { id, role: "assistant", text: "", error }],
  }
}

export function settleStreaming(state: AssistantChatState): AssistantChatState {
  return { ...state, messages: state.messages.map((message) => ({ ...message, streaming: false })) }
}

function applyCreated(state: AssistantChatState, message: AssistantApi.Message): AssistantChatState {
  if (message.kind === "compaction") {
    return { ...state, hiddenMessageIds: new Set([...state.hiddenMessageIds, message.id]) }
  }
  if (state.messages.some((existing) => existing.id === message.id)) return state
  if (message.role === "user" && state.pendingUserClientId) {
    return {
      ...withMessage(state, state.pendingUserClientId, (pending) => ({ ...pending, id: message.id })),
      pendingUserClientId: null,
    }
  }
  const streaming = message.role === "assistant"
  return {
    ...state,
    messages: [...state.messages, { id: message.id, role: message.role, text: message.text, streaming }],
  }
}

function applyFailed(state: AssistantChatState, event: Extract<AssistantApi.Event, { type: "session.turn.failed" }>) {
  const settled = settleStreaming(state)
  const messageId = event.messageId
  if (messageId && settled.messages.some((message) => message.id === messageId)) {
    return withMessage(settled, messageId, (message) => ({ ...message, error: AssistantApi.failureText(event.code) }))
  }
  return appendErrorMessage(settled, event.turnId, AssistantApi.failureText(event.code))
}

export function applyAssistantEvent(
  state: AssistantChatState,
  event: AssistantApi.Event,
  activeSessionId: string | null,
): AssistantChatState {
  if (event.sessionId !== activeSessionId) return state
  switch (event.type) {
    case "message.created":
      return applyCreated(state, event.message)
    case "message.text.appended":
      if (state.hiddenMessageIds.has(event.messageId)) return state
      return withMessage(state, event.messageId, (message) => ({ ...message, text: message.text + event.delta }))
    case "message.completed":
      return withMessage(state, event.messageId, (message) => ({
        ...message,
        streaming: false,
        ...(unansweredAssistant(message, event.finishReason) ? { error: AssistantApi.failureText("assistant_request_failed") } : {}),
      }))
    case "session.turn.failed":
      return applyFailed(state, event)
    case "session.turn.finished":
    case "session.turn.cancelled":
      return settleStreaming(state)
    default:
      return state
  }
}

export function hydrateChatState(messages: readonly AssistantApi.Message[]): AssistantChatState {
  const hidden = messages.filter((message) => message.kind === "compaction").map((message) => message.id)
  const visible = messages
    .filter((message) => message.kind === "chat")
    .map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text,
      streaming: false,
      ...assistantError(message),
    }))
  return { messages: visible, pendingUserClientId: null, hiddenMessageIds: new Set(hidden) }
}

function unansweredAssistant(message: AssistantChatMessage, finishReason: AssistantApi.FinishReason): boolean {
  return message.text.trim().length === 0 && !message.error && finishReason !== "cancelled"
}

function assistantError(message: AssistantApi.Message): { error: string } | Record<string, never> {
  if (message.errorCode !== null) return { error: AssistantApi.failureText(message.errorCode) }
  const unanswered =
    message.role === "assistant" &&
    message.text.trim().length === 0 &&
    message.finishReason !== null &&
    message.finishReason !== "cancelled"
  if (unanswered) return { error: AssistantApi.failureText("assistant_request_failed") }
  return {}
}

export function latestPromptTokens(messages: readonly AssistantApi.Message[]): number {
  const usage = [...messages]
    .reverse()
    .map((message) => (message.role === "assistant" && message.usage ? AssistantApi.promptTokensOf(message.usage) : 0))
    .find((tokens) => tokens > 0)
  return usage ?? 0
}

export function isTerminalEvent(event: AssistantApi.Event): boolean {
  return AssistantApi.TERMINAL_EVENT_TYPES.includes(event.type)
}
