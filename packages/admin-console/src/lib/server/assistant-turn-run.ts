import { assistantFinishReason } from "#lib/server/assistant-finish-reason.ts"
import { eq } from "drizzle-orm"
import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import type { AssistantContext } from "@vindcom/platform-core/schemas/assistant-context"
import { db } from "#db"
import { auditTrailTable, chatMessagePartTable, chatMessageTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { generateSortKey } from "#lib/server/chat-utils.ts"
import type { AssistantTurn } from "#lib/server/assistant-turns.ts"
import { emitAssistantEvent, type AssistantAudience } from "#lib/server/assistant-events.ts"
import { resolveMessageCostMicroCents } from "#lib/server/usage-pricing.ts"
import { buildAssistantSystemPrompts } from "#lib/server/assistant-prompt.ts"
import { createAssistantToolContext } from "#lib/server/assistant-tools.ts"
import type { AssistantToolName } from "#lib/server/assistant-tools.ts"
import { streamAssistantChat, type StreamChatResult } from "#lib/server/assistant-engine.ts"
import { gatewayChatBaseUrl } from "#lib/server/gateway-chat-url.ts"
import { consoleAssistantGateway } from "#lib/server/console-gateway-assertion.ts"
import type { ConsoleAssistantModelOption } from "#lib/server/assistant-models.ts"
import type { AssistantContextPolicy } from "#lib/server/assistant-memory-config.ts"
import {
  buildAssistantConversationMessages,
  canAutoCompactSession,
  compactAssistantSession,
  currentPromptTokens,
  loadAssistantSessionHistory,
} from "#lib/server/assistant-compaction-run.ts"
import { assistantFailureCode, shouldCompact } from "#lib/server/assistant-compaction.ts"
import { toAssistantMessage, toAssistantUsage } from "#lib/server/assistant-wire.ts"
import {
  AssistantTurnFailure,
  assistantTurnFailureDetail,
  driveAssistantTurn,
} from "#lib/server/assistant-turn-lifecycle.ts"
import { signAuditRow } from "#lib/server/audit-signing.ts"

export type AssistantReplyInput = {
  readonly auth: AuthContext
  readonly userId: string
  readonly sessionId: string
  readonly personaName: string
  readonly model: AssistantApi.ModelRef
  readonly pricing: unknown
  readonly providerConfig: Record<string, unknown>
  readonly contextLimit: number
  readonly outputLimit: number
  readonly contextPolicy: AssistantContextPolicy
  readonly context: AssistantContext.Payload
  readonly requestIp: string
  readonly allowedModels: () => Promise<readonly ConsoleAssistantModelOption[]>
  readonly turn: AssistantTurn
  readonly userMessage: AssistantApi.Message
}

type ReplyMessage = { readonly messageId: string; readonly textPartId: string }

function audienceOf(input: AssistantReplyInput): AssistantAudience {
  return { tenantId: input.auth.tenantId, userId: input.userId }
}

async function compactIfNeeded(input: AssistantReplyInput): Promise<void> {
  const history = await loadAssistantSessionHistory(input.sessionId)
  const promptTokens = currentPromptTokens(history.filter((message) => message.id !== input.userMessage.id))
  const due = shouldCompact({
    promptTokens,
    contextLimit: input.contextLimit,
    outputLimit: input.outputLimit,
    autoCompaction: input.contextPolicy.autoCompaction,
    thresholdPercent: input.contextPolicy.compactionThresholdPercent,
  })
  if (!due || !canAutoCompactSession(input.sessionId)) return
  await compactAssistantSession({
    auth: input.auth,
    userId: input.userId,
    sessionId: input.sessionId,
    turnId: input.turn.turnId,
    parentUserMessageId: input.userMessage.id,
    providerId: input.model.providerId,
    modelId: input.model.modelId,
    providerConfig: input.providerConfig,
    contextLimit: input.contextLimit,
    outputLimit: input.outputLimit,
    personaName: input.personaName,
    auto: true,
    requestIp: input.requestIp,
    allowedModels: input.allowedModels,
    abort: input.turn.signal,
  })
}

async function createReplyMessage(input: AssistantReplyInput): Promise<ReplyMessage> {
  const [assistantMessage] = await db()
    .insert(chatMessageTable)
    .values({
      sessionId: input.sessionId,
      tenantId: input.auth.tenantId,
      role: "assistant",
      agent: input.personaName,
      modelProvider: input.model.providerId,
      modelId: input.model.modelId,
      sortKey: generateSortKey(),
    })
    .returning()
  const [textPart] = await db()
    .insert(chatMessagePartTable)
    .values({
      messageId: assistantMessage!.id,
      sessionId: input.sessionId,
      tenantId: input.auth.tenantId,
      type: "text",
      content: "",
      sortKey: generateSortKey(),
    })
    .returning()
  emitAssistantEvent(audienceOf(input), {
    type: "message.created",
    sessionId: input.sessionId,
    turnId: input.turn.turnId,
    message: toAssistantMessage(assistantMessage!, []),
  })
  return { messageId: assistantMessage!.id, textPartId: textPart!.id }
}

async function recordReply(
  input: AssistantReplyInput,
  reply: ReplyMessage,
  result: StreamChatResult,
  audit: { readonly traceId: string; readonly latencyMs: number; readonly lastTool: AssistantToolName | null },
): Promise<void> {
  const { usage } = result
  const finishReason = assistantFinishReason(result.finishReason)
  const costMicroCents = await resolveMessageCostMicroCents({
    pricing: input.pricing,
    providerId: input.model.providerId,
    modelId: input.model.modelId,
    inputTokens: usage.promptTokens,
    outputTokens: usage.completionTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  })
  const [stored] = await db()
    .update(chatMessageTable)
    .set({
      tokensInput: usage.promptTokens,
      tokensOutput: usage.completionTokens,
      tokensReasoning: usage.reasoningTokens,
      tokensCacheRead: usage.cacheReadTokens ?? 0,
      tokensCacheWrite: usage.cacheWriteTokens ?? 0,
      costMicroCents,
      finishReason,
    })
    .where(eq(chatMessageTable.id, reply.messageId))
    .returning()
  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow({
        tenantId: input.auth.tenantId,
        actorId: input.userId,
        actorEmail: input.auth.email,
        action: "assistant_message",
        resource: "assistant_session",
        resourceId: input.sessionId,
        details: {
          modelProvider: input.model.providerId,
          modelId: input.model.modelId,
          persona: input.personaName,
          route: input.context.route,
          traceId: audit.traceId,
          tokensInput: usage.promptTokens,
          tokensOutput: usage.completionTokens,
          costMicroCents,
          finishReason,
          latencyMs: audit.latencyMs,
          lastTool: audit.lastTool,
        },
        ipAddress: input.requestIp,
      }),
    )
    .catch(() => undefined)
  emitAssistantEvent(audienceOf(input), {
    type: "message.completed",
    sessionId: input.sessionId,
    messageId: reply.messageId,
    usage: toAssistantUsage(stored!),
    finishReason,
  })
}

async function recordFailure(
  input: AssistantReplyInput,
  reply: ReplyMessage,
  error: unknown,
  traceId: string,
): Promise<AssistantTurnFailure> {
  const cancelled = input.turn.signal.aborted
  await db()
    .update(chatMessageTable)
    .set({ finishReason: cancelled ? "cancelled" : "error" })
    .where(eq(chatMessageTable.id, reply.messageId))
  const detail = assistantTurnFailureDetail(
    assistantFailureCode(error, input.contextPolicy.autoCompaction),
    reply.messageId,
  )
  if (!cancelled) {
    await db().insert(chatMessagePartTable).values({
      messageId: reply.messageId,
      sessionId: input.sessionId,
      tenantId: input.auth.tenantId,
      type: "error",
      content: detail.code,
      sortKey: generateSortKey(),
    })
    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow({
          tenantId: input.auth.tenantId,
          actorId: input.userId,
          actorEmail: input.auth.email,
          action: "assistant_message.error",
          resource: "assistant_session",
          resourceId: input.sessionId,
          details: { traceId, messageId: reply.messageId },
          ipAddress: input.requestIp,
        }),
      )
      .catch(() => undefined)
  }
  return new AssistantTurnFailure(detail, { cause: error })
}

async function streamReply(input: AssistantReplyInput): Promise<void> {
  await compactIfNeeded(input)
  const conversationMessages = await buildAssistantConversationMessages(input.sessionId)
  const systemPrompts = await buildAssistantSystemPrompts(input.auth.tenantId, input.personaName, input.context)
  const traceId = crypto.randomUUID()
  const toolContext = await createAssistantToolContext(input.auth, {
    sessionId: input.sessionId,
    traceId,
    userId: input.userId,
    requestIp: input.requestIp,
  })
  const reply = await createReplyMessage(input)
  const audience = audienceOf(input)
  const collected = { text: "", lastTool: null as AssistantToolName | null }
  const startedAt = Date.now()
  try {
    const result = await streamAssistantChat({
      provider: { id: input.model.providerId, modelId: input.model.modelId, apiConfig: input.providerConfig },
      gateway: {
        ...consoleAssistantGateway(input.auth),
        url: gatewayChatBaseUrl(),
        sessionId: input.sessionId,
      },
      messages: conversationMessages,
      system: systemPrompts,
      abort: input.turn.signal,
      toolContext,
      onToolStart: (toolName) => {
        collected.lastTool = toolName
        emitAssistantEvent(audience, {
          type: "session.tool.started",
          sessionId: input.sessionId,
          turnId: input.turn.turnId,
          toolName,
        })
      },
      onDelta: (delta) => {
        collected.text += delta
        if (!delta) return
        emitAssistantEvent(audience, {
          type: "message.text.appended",
          sessionId: input.sessionId,
          messageId: reply.messageId,
          delta,
        })
      },
    })
    await saveText(reply, collected.text)
    await recordReply(input, reply, result, {
      traceId,
      latencyMs: Date.now() - startedAt,
      lastTool: collected.lastTool,
    })
  } catch (error) {
    if (collected.text) await saveText(reply, collected.text)
    throw await recordFailure(input, reply, error, traceId)
  }
}

async function saveText(reply: ReplyMessage, text: string): Promise<void> {
  await db().update(chatMessagePartTable).set({ content: text }).where(eq(chatMessagePartTable.id, reply.textPartId))
}

export async function runAssistantReply(input: AssistantReplyInput): Promise<void> {
  const audience = audienceOf(input)
  await driveAssistantTurn({
    audience,
    sessionId: input.sessionId,
    turn: input.turn,
    kind: "message",
    work: async () => {
      emitAssistantEvent(audience, {
        type: "message.created",
        sessionId: input.sessionId,
        turnId: input.turn.turnId,
        message: input.userMessage,
      })
      await streamReply(input)
    },
  })
}
