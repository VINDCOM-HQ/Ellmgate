import type { GatewayAttachment, GatewayMessage, GatewaySession } from "@/api/gateway-client"
import type {
  ThreadAssistantMessage,
  ThreadBlock,
  ThreadMessage,
  ThreadSession,
  ThreadUserMessage,
} from "@/types/chat-thread"

export type SessionMessageRow = {
  info: ThreadMessage
  parts: ThreadBlock[]
  attachments?: GatewayAttachment[]
  pendingAttachmentNames?: string[]
}

export const OPTIMISTIC_USER_ID = "gw-optimistic-user"
export const STREAMING_ASSISTANT_ID = "gw-streaming-assistant"

export function gatewaySessionToThread(row: GatewaySession): ThreadSession {
  const created = Date.parse(row.createdAt) || Date.now()
  const updated = Date.parse(row.updatedAt) || created
  return { id: row.id, title: row.title, time: { created, updated } }
}

function emptyTokens(): ThreadAssistantMessage["tokens"] {
  return { input: 0, output: 0, cache: { read: 0, write: 0 } }
}

function textBlock(id: string, sessionId: string, messageId: string, text: string, synthetic?: boolean): ThreadBlock {
  return {
    id,
    sessionId: sessionId,
    messageId: messageId,
    type: "text",
    text,
    ...(synthetic ? { synthetic } : {}),
  }
}

export function gatewayMessageToRow(m: GatewayMessage, sessionId: string): SessionMessageRow {
  const time = { created: Date.parse(m.createdAt) || Date.now() }
  const info: ThreadMessage =
    m.role === "assistant"
      ? {
          id: m.id,
          sessionId: sessionId,
          role: "assistant",
          personaName: m.personaName ?? undefined,
          time,
          parentId: "",
          modelId: m.modelId ?? "",
          providerId: m.providerId ?? "",
          tokens: { ...emptyTokens(), input: m.tokensPrompt, output: m.tokensCompletion },
        }
      : {
          id: m.id,
          sessionId: sessionId,
          role: "user",
          time,
          agent: m.personaName ?? "",
          model: { providerId: m.providerId ?? "", modelId: m.modelId ?? "" },
        }
  return { info, parts: [textBlock(`${m.id}-0`, sessionId, m.id, m.content)], attachments: m.attachments }
}

export function patchUserRowContent(row: SessionMessageRow, text: string): SessionMessageRow {
  return { info: row.info, parts: [textBlock(`${row.info.id}-edit`, row.info.sessionId, row.info.id, text)] }
}

export function buildOptimisticUserRow(
  sessionId: string,
  text: string,
  modelId: string,
  providerId: string,
  agent: string,
  attachmentNames: string[],
): SessionMessageRow {
  const info: ThreadUserMessage = {
    id: OPTIMISTIC_USER_ID,
    sessionId: sessionId,
    role: "user",
    time: { created: Date.now() },
    agent,
    model: { providerId, modelId: modelId },
  }
  return {
    info,
    parts: [textBlock(`${OPTIMISTIC_USER_ID}-0`, sessionId, OPTIMISTIC_USER_ID, text, true)],
    pendingAttachmentNames: attachmentNames,
  }
}

export function buildStreamingAssistantRow(
  sessionId: string,
  text: string,
  modelId: string,
  providerId: string,
  personaName?: string,
): SessionMessageRow {
  const info: ThreadAssistantMessage = {
    id: STREAMING_ASSISTANT_ID,
    personaName,
    sessionId: sessionId,
    role: "assistant",
    time: { created: Date.now() },
    parentId: OPTIMISTIC_USER_ID,
    modelId: modelId,
    providerId,
    tokens: emptyTokens(),
  }
  return {
    info,
    parts: [textBlock(`${STREAMING_ASSISTANT_ID}-0`, sessionId, STREAMING_ASSISTANT_ID, text, true)],
  }
}
