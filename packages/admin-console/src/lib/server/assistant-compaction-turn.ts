import { and, eq } from "drizzle-orm"
import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { db } from "#db"
import { chatSessionTable, llmConfigTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { claimAssistantTurn, type AssistantTurn } from "#lib/server/assistant-turns.ts"
import {
  assertConsoleAssistantReady,
  resolveConsoleAssistant,
  resolveMatchedRoleIds,
} from "#lib/server/assistant-persona.ts"
import { modelLimits } from "#lib/server/assistant-compaction-model.ts"
import { listConsoleAssistantModels, type ConsoleAssistantModelOption } from "#lib/server/assistant-models.ts"
import { compactAssistantSession, loadAssistantSessionHistory } from "#lib/server/assistant-compaction-run.ts"
import { driveAssistantTurn, startInBackground } from "#lib/server/assistant-turn-lifecycle.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export type StartAssistantCompactionInput = {
  readonly auth: AuthContext
  readonly userId: string
  readonly session: typeof chatSessionTable.$inferSelect
  readonly requestIp: string
}

type CompactionPlan = {
  readonly personaName: string
  readonly model: AssistantApi.ModelRef
  readonly providerConfig: Record<string, unknown>
  readonly allowedModels: () => Promise<readonly ConsoleAssistantModelOption[]>
}

async function planCompaction(input: StartAssistantCompactionInput): Promise<CompactionPlan> {
  const { auth, session } = input
  const matchedRoleIds = await resolveMatchedRoleIds(auth)
  const permissionFlags = await getMergedPermissionFlags(auth)
  const bypassUserAccessChecks = permissionFlags.manage_platform === true
  const resolution = assertConsoleAssistantReady(
    await resolveConsoleAssistant(auth, matchedRoleIds, undefined, { bypassUserAccessChecks }),
  )
  const model = {
    providerId: session.modelProvider ?? resolution.providerId,
    modelId: session.modelId ?? resolution.modelId,
  }
  const [llmConfig] = await db()
    .select()
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, auth.tenantId),
        eq(llmConfigTable.providerId, model.providerId),
        eq(llmConfigTable.modelId, model.modelId),
        eq(llmConfigTable.enabled, true),
        EditionLimitState.excludingModels(await EditionLimitState.pausedModelIds(auth.tenantId)),
      ),
    )
    .limit(1)
  if (!llmConfig) throw new ApiError(403, "Assigned model is not available", "model_not_available")
  const providerConfig = await readTenantField<Record<string, unknown>>(
    llmConfig.providerConfigEnc,
    auth.tenantId,
    {},
    "llm_config.provider_config",
  )
  const allowedModels = async () =>
    (
      await listConsoleAssistantModels(auth.tenantId, resolution.personaName, matchedRoleIds, {
        bypassUserAccessChecks,
      })
    ).models
  return { personaName: resolution.personaName, model, providerConfig, allowedModels }
}

async function compactUnderTurn(
  input: StartAssistantCompactionInput,
  plan: CompactionPlan,
  turn: AssistantTurn,
): Promise<void> {
  const history = await loadAssistantSessionHistory(input.session.id)
  const lastUserMessage = [...history].reverse().find((message) => message.role === "user")
  if (!lastUserMessage) return
  const limits = await modelLimits(plan.model.providerId, plan.model.modelId, plan.providerConfig)
  await compactAssistantSession({
    auth: input.auth,
    userId: input.userId,
    sessionId: input.session.id,
    turnId: turn.turnId,
    parentUserMessageId: lastUserMessage.id,
    providerId: plan.model.providerId,
    modelId: plan.model.modelId,
    providerConfig: plan.providerConfig,
    contextLimit: limits.context,
    outputLimit: limits.output,
    personaName: plan.personaName,
    auto: false,
    abort: turn.signal,
    requestIp: input.requestIp,
    allowedModels: plan.allowedModels,
  })
}

export async function startAssistantCompaction(
  input: StartAssistantCompactionInput,
): Promise<AssistantApi.AcceptedCompaction> {
  const plan = await planCompaction(input)
  const audience = { tenantId: input.auth.tenantId, userId: input.userId }
  const turn = await claimAssistantTurn({ ...audience, sessionId: input.session.id })
  startInBackground(() =>
    driveAssistantTurn({
      audience,
      sessionId: input.session.id,
      turn,
      kind: "compaction",
      work: () => compactUnderTurn(input, plan, turn),
    }),
  )
  return { sessionId: input.session.id, turnId: turn.turnId }
}
