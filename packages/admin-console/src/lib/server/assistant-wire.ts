import { assistantFinishReason } from "#lib/server/assistant-finish-reason.ts"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import type { chatMessagePartTable, chatMessageTable, chatSessionTable } from "#schema"

type SessionRow = typeof chatSessionTable.$inferSelect
type MessageRow = typeof chatMessageTable.$inferSelect
type PartRow = Pick<typeof chatMessagePartTable.$inferSelect, "type" | "content">

export function toAssistantSession(row: SessionRow): AssistantApi.Session {
  return {
    id: row.id,
    title: row.title,
    providerId: row.modelProvider ?? null,
    modelId: row.modelId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export function toAssistantUsage(row: MessageRow): AssistantApi.Usage {
  return {
    inputTokens: row.tokensInput,
    outputTokens: row.tokensOutput,
    reasoningTokens: row.tokensReasoning,
    cacheReadTokens: row.tokensCacheRead,
    cacheWriteTokens: row.tokensCacheWrite,
  }
}

function isCompaction(row: MessageRow): boolean {
  return row.summary || row.mode === "compaction"
}

export function toAssistantMessage(row: MessageRow, parts: readonly PartRow[]): AssistantApi.Message {
  const role = row.role === "user" ? "user" : "assistant"
  const text = parts
    .filter((part) => part.type === "text")
    .map((part) => part.content ?? "")
    .join("\n")
  const errorPart = parts.find((part) => part.type === "error")
  return {
    id: row.id,
    sessionId: row.sessionId,
    role,
    kind: isCompaction(row) ? "compaction" : "chat",
    text,
    errorCode: errorPart ? AssistantApi.FailureCode.parse(errorPart.content) : null,
    providerId: row.modelProvider ?? null,
    modelId: row.modelId ?? null,
    usage: role === "assistant" ? toAssistantUsage(row) : null,
    finishReason: row.finishReason === null ? null : assistantFinishReason(row.finishReason),
    createdAt: row.createdAt.toISOString(),
  }
}
