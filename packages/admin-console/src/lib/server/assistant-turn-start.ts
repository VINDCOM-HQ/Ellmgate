import { and, eq } from "drizzle-orm"
import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { db } from "#db"
import { chatMessagePartTable, chatMessageTable, chatSessionTable, llmConfigTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { generateSortKey } from "#lib/server/chat-utils.ts"
import { claimAssistantTurn, type AssistantTurn } from "#lib/server/assistant-turns.ts"
import { enforceLicense, enforceTenantEnabled, enforceUsageLimits } from "#lib/server/chat-enterprise.ts"
import { resolveUsageAttribution } from "#lib/server/usage-attribution.ts"
import {
  assertConsoleAssistantReady,
  resolveConsoleAssistant,
  resolveMatchedRoleIds,
} from "#lib/server/assistant-persona.ts"
import {
  isConsoleAssistantModelAllowed,
  listConsoleAssistantModels,
  type ConsoleAssistantModelOption,
} from "#lib/server/assistant-models.ts"
import { loadAssistantContextPolicy } from "#lib/server/assistant-memory-config.ts"
import { modelLimits } from "#lib/server/assistant-compaction-model.ts"
import { currentPromptTokens, loadAssistantSessionHistory } from "#lib/server/assistant-compaction-run.ts"
import {
  CONTEXT_OVERFLOW_CODE,
  estimateTokenCount,
  preflightOverflowMessage,
} from "#lib/server/assistant-compaction.ts"
import { providerCanCallModel } from "#lib/provider-auth.ts"
import { runAssistantReply, type AssistantReplyInput } from "#lib/server/assistant-turn-run.ts"
import { startInBackground } from "#lib/server/assistant-turn-lifecycle.ts"
import { toAssistantMessage } from "#lib/server/assistant-wire.ts"
import { describeChat } from "#lib/server/assistant-session-title.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export type StartAssistantTurnInput = {
  readonly auth: AuthContext
  readonly userId: string
  readonly session: typeof chatSessionTable.$inferSelect
  readonly body: AssistantApi.CreateTurnBody
  readonly requestIp: string
}

type Preflight = Omit<AssistantReplyInput, "turn" | "userMessage">

async function chooseModel(
  input: StartAssistantTurnInput,
  allowedModels: () => Promise<readonly ConsoleAssistantModelOption[]>,
  resolved: AssistantApi.ModelRef,
): Promise<AssistantApi.ModelRef> {
  const requested = input.body.model
  if (!requested) return { providerId: resolved.providerId, modelId: resolved.modelId }
  if (!isConsoleAssistantModelAllowed(await allowedModels(), requested.providerId, requested.modelId)) {
    throw new ApiError(400, "Selected model is not available for the console assistant", "model_not_available")
  }
  return requested
}

async function enabledModelConfig(tenantId: string, model: AssistantApi.ModelRef) {
  const [llmConfig] = await db()
    .select()
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, tenantId),
        eq(llmConfigTable.providerId, model.providerId),
        eq(llmConfigTable.modelId, model.modelId),
        eq(llmConfigTable.enabled, true),
        EditionLimitState.excludingModels(await EditionLimitState.pausedModelIds(tenantId)),
      ),
    )
    .limit(1)
  if (!llmConfig) throw new ApiError(403, "Assigned model is not available", "model_not_available")
  return llmConfig
}

async function preflight(input: StartAssistantTurnInput): Promise<Preflight> {
  const { auth, userId, session, body } = input
  await enforceLicense(auth.tenantId)
  await enforceTenantEnabled(auth.tenantId)
  const matchedRoleIds = await resolveMatchedRoleIds(auth)
  const permissionFlags = await getMergedPermissionFlags(auth)
  const bypassUserAccessChecks = permissionFlags.manage_platform === true
  const resolution = assertConsoleAssistantReady(
    await resolveConsoleAssistant(auth, matchedRoleIds, body.text, { bypassUserAccessChecks }),
  )
  if (session.persona && session.persona !== resolution.personaName) {
    throw new ApiError(403, "Session persona mismatch")
  }
  const allowedModels = async () =>
    (
      await listConsoleAssistantModels(auth.tenantId, resolution.personaName, matchedRoleIds, {
        bypassUserAccessChecks,
      })
    ).models
  const model = await chooseModel(input, allowedModels, resolution)
  const llmConfig = await enabledModelConfig(auth.tenantId, model)
  const usageAttribution = await resolveUsageAttribution(auth.tenantId, userId)
  await enforceUsageLimits(auth.tenantId, userId, matchedRoleIds, usageAttribution.departmentId)
  const providerConfig = await readTenantField<Record<string, unknown>>(
    llmConfig.providerConfigEnc,
    auth.tenantId,
    {},
    "llm_config.provider_config",
  )
  if (!providerCanCallModel(providerConfig)) {
    throw new ApiError(403, "Provider has no credentials configured", "provider_not_configured")
  }
  const limits = await modelLimits(model.providerId, model.modelId, providerConfig)
  const contextPolicy = await loadAssistantContextPolicy(auth.tenantId)
  const history = await loadAssistantSessionHistory(session.id)
  const overflowMessage = preflightOverflowMessage({
    autoCompaction: contextPolicy.autoCompaction,
    promptTokens: currentPromptTokens(history) + estimateTokenCount([{ role: "user", content: body.text }]),
    contextLimit: limits.context,
    outputLimit: limits.output,
  })
  if (overflowMessage) throw new ApiError(400, overflowMessage, CONTEXT_OVERFLOW_CODE)
  return {
    auth,
    userId,
    sessionId: session.id,
    personaName: resolution.personaName,
    model,
    pricing: llmConfig.pricing,
    providerConfig,
    contextLimit: limits.context,
    outputLimit: limits.output,
    contextPolicy,
    context: body.context,
    requestIp: input.requestIp,
    allowedModels,
  }
}

function sessionTitle(current: string, text: string): string | undefined {
  if (current !== "Console assistant" && current !== "New chat") return undefined
  return describeChat(text)
}

async function storeUserMessage(ready: Preflight, text: string, currentTitle: string): Promise<AssistantApi.Message> {
  const [userMessage] = await db()
    .insert(chatMessageTable)
    .values({
      sessionId: ready.sessionId,
      tenantId: ready.auth.tenantId,
      role: "user",
      agent: ready.personaName,
      modelProvider: ready.model.providerId,
      modelId: ready.model.modelId,
      sortKey: generateSortKey(),
    })
    .returning()
  const parts = [{ type: "text", content: text }] as const
  await db().insert(chatMessagePartTable).values({
    messageId: userMessage!.id,
    sessionId: ready.sessionId,
    tenantId: ready.auth.tenantId,
    type: "text",
    content: text,
    sortKey: generateSortKey(),
  })
  const title = sessionTitle(currentTitle, text)
  await db()
    .update(chatSessionTable)
    .set({
      modelProvider: ready.model.providerId,
      modelId: ready.model.modelId,
      persona: ready.personaName,
      ...(title ? { title } : {}),
    })
    .where(eq(chatSessionTable.id, ready.sessionId))
  return toAssistantMessage(userMessage!, parts)
}

async function storeUnderTurn(
  ready: Preflight,
  turn: AssistantTurn,
  text: string,
  currentTitle: string,
): Promise<AssistantApi.Message> {
  try {
    return await storeUserMessage(ready, text, currentTitle)
  } catch (error) {
    await turn.release()
    throw error
  }
}

export async function startAssistantTurn(input: StartAssistantTurnInput): Promise<AssistantApi.AcceptedTurn> {
  const ready = await preflight(input)
  const turn = await claimAssistantTurn({
    tenantId: input.auth.tenantId,
    userId: input.userId,
    sessionId: input.session.id,
  })
  const userMessage = await storeUnderTurn(ready, turn, input.body.text, input.session.title)
  startInBackground(() => runAssistantReply({ ...ready, turn, userMessage }))
  return { sessionId: input.session.id, turnId: turn.turnId, userMessageId: userMessage.id }
}
