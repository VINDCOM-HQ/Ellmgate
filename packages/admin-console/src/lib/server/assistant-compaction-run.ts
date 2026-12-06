import { assistantFinishReason } from "#lib/server/assistant-finish-reason.ts"
import { asc, eq } from "drizzle-orm"
import { db } from "#db"
import { auditTrailTable, chatMessagePartTable, chatMessageTable, chatSessionTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { generateSortKey } from "#lib/server/chat-utils.ts"
import { toAssistantMessage } from "#lib/server/assistant-wire.ts"
import { emitAssistantEvent } from "#lib/server/assistant-events.ts"
import { runCompactionSummary } from "#lib/server/assistant-engine.ts"
import { gatewayChatBaseUrl } from "#lib/server/gateway-chat-url.ts"
import { consoleAssistantGateway } from "#lib/server/console-gateway-assertion.ts"
import { MemoryService } from "#lib/server/memory-service.ts"
import { loadAssistantContextPolicy } from "#lib/server/assistant-memory-config.ts"
import { resolveAssistantCompactionTarget, type CompactionTarget } from "#lib/server/assistant-compaction-model.ts"
import type { ConsoleAssistantModelOption } from "#lib/server/assistant-models.ts"
import {
  AUTO_COMPACTION_COOLDOWN_MS,
  buildCompactionPrompt,
  buildConversationMessages,
  collectSessionHistory,
  currentPromptTokens,
  estimatePromptTokensFallback,
  filterMessagesForCompactionInput,
  findLastValidCompactionBoundary,
  hasValidSummaryText,
  lastAssistantPromptTokens,
  messageText,
  type SessionHistoryMessage,
  truncateMessagesForCompactionInput,
  usableContextTokens,
} from "./assistant-compaction"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const lastAutoCompactionAt = new Map<string, number>()

export type CompactAssistantSessionInput = {
  auth: AuthContext
  userId: string
  sessionId: string
  turnId: string
  parentUserMessageId: string
  providerId: string
  modelId: string
  providerConfig: Record<string, unknown>
  contextLimit: number
  outputLimit: number
  personaName: string
  auto: boolean
  requestIp: string
  allowedModels: () => Promise<readonly ConsoleAssistantModelOption[]>
  abort?: AbortSignal
}

export type CompactAssistantSessionResult = {
  compacted: boolean
  summaryMessageId?: string
  promptTokensAfter?: number
}

export async function loadAssistantSessionHistory(sessionId: string): Promise<SessionHistoryMessage[]> {
  const messages = await db()
    .select({
      id: chatMessageTable.id,
      role: chatMessageTable.role,
      sortKey: chatMessageTable.sortKey,
      summary: chatMessageTable.summary,
      parentMessageId: chatMessageTable.parentMessageId,
      mode: chatMessageTable.mode,
      finishReason: chatMessageTable.finishReason,
      tokensInput: chatMessageTable.tokensInput,
      tokensCacheRead: chatMessageTable.tokensCacheRead,
      tokensCacheWrite: chatMessageTable.tokensCacheWrite,
    })
    .from(chatMessageTable)
    .where(eq(chatMessageTable.sessionId, sessionId))
    .orderBy(asc(chatMessageTable.sortKey))

  const parts = await db()
    .select({
      id: chatMessagePartTable.id,
      messageId: chatMessagePartTable.messageId,
      type: chatMessagePartTable.type,
      content: chatMessagePartTable.content,
      metadata: chatMessagePartTable.metadata,
    })
    .from(chatMessagePartTable)
    .where(eq(chatMessagePartTable.sessionId, sessionId))
    .orderBy(asc(chatMessagePartTable.sortKey))

  const partsByMessage = new Map<
    string,
    Array<{ id: string; type: string; content: string | null; metadata: Record<string, unknown> | null }>
  >()
  for (const part of parts) {
    const list = partsByMessage.get(part.messageId) ?? []
    list.push({
      id: part.id,
      type: part.type,
      content: part.content,
      metadata: (part.metadata ?? null) as Record<string, unknown> | null,
    })
    partsByMessage.set(part.messageId, list)
  }

  return collectSessionHistory(messages, partsByMessage)
}

export function canAutoCompactSession(sessionId: string): boolean {
  const lastAt = lastAutoCompactionAt.get(sessionId)
  if (!lastAt) return true
  return Date.now() - lastAt >= AUTO_COMPACTION_COOLDOWN_MS
}

export async function compactAssistantSession(
  input: CompactAssistantSessionInput,
): Promise<CompactAssistantSessionResult> {
  const policy = await loadAssistantContextPolicy(input.auth.tenantId)
  const history = await loadAssistantSessionHistory(input.sessionId)
  const boundary = findLastValidCompactionBoundary(history)
  const compactionInput = filterMessagesForCompactionInput(history, input.parentUserMessageId, boundary)

  if (compactionInput.length === 0) {
    return { compacted: false }
  }

  if (input.auto && !canAutoCompactSession(input.sessionId)) {
    return { compacted: false }
  }

  const prompt = buildCompactionPrompt()
  const conversationInput = compactionInput
    .map((message) => ({
      role: message.role as "user" | "assistant",
      content: messageText(message),
    }))
    .filter((message) => message.content.length > 0)

  const sessionTarget: CompactionTarget = {
    providerId: input.providerId,
    modelId: input.modelId,
    providerConfig: input.providerConfig,
    contextLimit: input.contextLimit,
    outputLimit: input.outputLimit,
  }
  const preferredTarget = await resolveAssistantCompactionTarget({
    tenantId: input.auth.tenantId,
    policyModel: policy.compactionModel,
    session: sessionTarget,
    allowedModels: input.allowedModels,
  }).catch(() => sessionTarget)
  const candidates = preferredTarget === sessionTarget ? [sessionTarget] : [preferredTarget, sessionTarget]

  const summary = await summariseWithFirstAvailable(input, candidates, conversationInput, prompt)
  if (!summary) {
    return { compacted: false }
  }
  const { result: summaryResult, target } = summary

  const summarySortKey = generateSortKey()
  const [summaryMessage] = await db()
    .insert(chatMessageTable)
    .values({
      sessionId: input.sessionId,
      tenantId: input.auth.tenantId,
      role: "assistant",
      agent: input.personaName,
      modelProvider: target.providerId,
      modelId: target.modelId,
      summary: true,
      parentMessageId: input.parentUserMessageId,
      mode: "compaction",
      sortKey: summarySortKey,
      tokensInput: summaryResult.usage.promptTokens,
      tokensOutput: summaryResult.usage.completionTokens,
      tokensReasoning: summaryResult.usage.reasoningTokens,
      tokensCacheRead: summaryResult.usage.cacheReadTokens ?? 0,
      tokensCacheWrite: summaryResult.usage.cacheWriteTokens ?? 0,
      finishReason: assistantFinishReason(summaryResult.finishReason),
    })
    .returning()

  await db()
    .update(chatMessageTable)
    .set({ sortKey: generateSortKey() })
    .where(eq(chatMessageTable.id, input.parentUserMessageId))

  const [summaryPart] = await db()
    .insert(chatMessagePartTable)
    .values({
      messageId: summaryMessage!.id,
      sessionId: input.sessionId,
      tenantId: input.auth.tenantId,
      type: "text",
      content: summaryResult.text,
      sortKey: generateSortKey(),
    })
    .returning()

  await db()
    .insert(chatMessagePartTable)
    .values({
      messageId: input.parentUserMessageId,
      sessionId: input.sessionId,
      tenantId: input.auth.tenantId,
      type: "compaction",
      content: null,
      metadata: { auto: input.auto },
      sortKey: generateSortKey(),
    })

  await db()
    .update(chatSessionTable)
    .set({ lastCompactedAt: new Date() })
    .where(eq(chatSessionTable.id, input.sessionId))

  if (input.auto) {
    lastAutoCompactionAt.set(input.sessionId, Date.now())
  }

  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow({
        tenantId: input.auth.tenantId,
        actorId: input.userId,
        actorEmail: input.auth.email,
        action: "assistant_compaction",
        resource: "assistant_session",
        resourceId: input.sessionId,
        details: {
          auto: input.auto,
          summaryMessageId: summaryMessage!.id,
          parentUserMessageId: input.parentUserMessageId,
          inputTokens: summaryResult.usage.promptTokens,
          outputTokens: summaryResult.usage.completionTokens,
          modelProvider: target.providerId,
          modelId: target.modelId,
        },
        ipAddress: input.requestIp,
      }),
    )
    .catch(() => undefined)

  const audience = { tenantId: input.auth.tenantId, userId: input.userId }

  if (policy.extractMemories) {
    void MemoryService.ingestMemory(input.auth.tenantId, input.userId, {
      content: summaryResult.text,
      category: "context",
      source: "session_summary",
      confidence: 0.7,
    }).catch(() => undefined)
  }

  const refreshedHistory = await loadAssistantSessionHistory(input.sessionId)
  const promptTokensAfter = currentPromptTokens(refreshedHistory)

  emitAssistantEvent(audience, {
    type: "message.created",
    sessionId: input.sessionId,
    turnId: input.turnId,
    message: toAssistantMessage(summaryMessage!, [summaryPart!]),
  })

  emitAssistantEvent(audience, {
    type: "session.context.compacted",
    sessionId: input.sessionId,
    turnId: input.turnId,
    auto: input.auto,
    summaryMessageId: summaryMessage!.id,
    promptTokensAfter,
  })

  return {
    compacted: true,
    summaryMessageId: summaryMessage!.id,
    promptTokensAfter,
  }
}

async function summariseWithFirstAvailable(
  input: CompactAssistantSessionInput,
  candidates: readonly CompactionTarget[],
  conversation: Array<{ role: "user" | "assistant"; content: string }>,
  prompt: string,
): Promise<{ result: Awaited<ReturnType<typeof runCompactionSummary>>; target: CompactionTarget } | null> {
  for (const target of candidates) {
    try {
      const gateway = {
        ...consoleAssistantGateway(input.auth),
        url: gatewayChatBaseUrl(),
        sessionId: input.sessionId,
      }
      const usableInput = usableContextTokens(target.contextLimit, target.outputLimit)
      const result = await runCompactionSummary({
        provider: { id: target.providerId, modelId: target.modelId, apiConfig: target.providerConfig },
        gateway,
        messages: truncateMessagesForCompactionInput(conversation, usableInput, prompt),
        prompt,
        abort: input.abort,
      })
      if (hasValidSummaryText(result.text)) return { result, target }
    } catch {
      if (input.abort?.aborted) return null
      continue
    }
  }
  return null
}

export async function buildAssistantConversationMessages(sessionId: string) {
  const history = await loadAssistantSessionHistory(sessionId)
  return buildConversationMessages(history)
}

export { buildConversationMessages, currentPromptTokens, lastAssistantPromptTokens, estimatePromptTokensFallback }
