import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import type { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { findModelInfo, getModelsDevData } from "#lib/server/models-dev.ts"
import type { ConsoleAssistantModelOption } from "#lib/server/assistant-models.ts"
import { providerCanCallModel } from "#lib/provider-auth.ts"
import { configuredModelLimit } from "#lib/server/model-limits.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export const DEFAULT_ASSISTANT_CONTEXT_LIMIT = 128_000
export const DEFAULT_ASSISTANT_OUTPUT_LIMIT = 8192

export type CompactionTarget = {
  readonly providerId: string
  readonly modelId: string
  readonly providerConfig: Record<string, unknown>
  readonly contextLimit: number
  readonly outputLimit: number
}

export type ResolveCompactionTargetInput = {
  readonly tenantId: string
  readonly policyModel: MemoryConfig.ModelRef | null
  readonly session: CompactionTarget
  readonly allowedModels: () => Promise<readonly ConsoleAssistantModelOption[]>
}

export function hasProviderCredentials(providerConfig: Record<string, unknown>): boolean {
  return providerCanCallModel(providerConfig)
}

export function isSameModel(target: CompactionTarget, model: MemoryConfig.ModelRef): boolean {
  return target.providerId === model.providerId && target.modelId === model.modelId
}

export async function modelLimits(
  providerId: string,
  modelId: string,
  providerConfig: Record<string, unknown> = {},
): Promise<{ context: number; output: number }> {
  const meta = findModelInfo(await getModelsDevData(), providerId, modelId)
  const fallback = {
    context: meta?.limit?.context ?? DEFAULT_ASSISTANT_CONTEXT_LIMIT,
    output: meta?.limit?.output ?? DEFAULT_ASSISTANT_OUTPUT_LIMIT,
  }
  return configuredModelLimit(providerId, providerConfig, fallback) ?? fallback
}

async function enabledProviderConfig(
  tenantId: string,
  model: MemoryConfig.ModelRef,
): Promise<Record<string, unknown> | null> {
  const [row] = await db()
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
  if (!row) return null
  const providerConfig = await readTenantField<Record<string, unknown>>(
    row.providerConfigEnc,
    tenantId,
    {},
    "llm_config.provider_config",
  )
  return hasProviderCredentials(providerConfig) ? providerConfig : null
}

export async function resolveAssistantCompactionTarget(input: ResolveCompactionTargetInput): Promise<CompactionTarget> {
  const model = input.policyModel
  if (!model || isSameModel(input.session, model)) return input.session
  const allowed = await input.allowedModels()
  if (!allowed.some((option) => option.providerId === model.providerId && option.modelId === model.modelId)) {
    return input.session
  }
  const providerConfig = await enabledProviderConfig(input.tenantId, model)
  if (!providerConfig) return input.session
  const limits = await modelLimits(model.providerId, model.modelId, providerConfig)
  return {
    providerId: model.providerId,
    modelId: model.modelId,
    providerConfig,
    contextLimit: limits.context,
    outputLimit: limits.output,
  }
}
