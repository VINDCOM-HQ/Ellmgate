import { reduce, type ChatState } from "./store"

export function apply(state: ChatState, message: unknown): ChatState {
  return reduce(state, { kind: "host", message } as never)
}

export function frame(event: string, data: Record<string, unknown>) {
  return { type: "engine.event.received" as const, frame: { event, workspace: "/w", data } }
}

export function textBlock(id: string, messageId: string, order: number, text: string) {
  return { id, sessionId: "sn_1", messageId, order, type: "text", text }
}

export function toolBlock(toolName: string, status: string, sessionId = "sn_1", extra: Record<string, unknown> = {}) {
  return {
    id: `bk_${toolName}`,
    sessionId,
    messageId: "mg_1",
    order: 1,
    type: "tool_call",
    callId: `tc_${toolName}`,
    toolName,
    progress: { status, input: {}, ...extra },
  }
}

