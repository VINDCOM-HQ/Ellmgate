import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, llmConfigTable } from "#schema"
import { findModelInfo, getModelsDevData } from "#lib/server/models-dev.ts"
import { collectPersonaModelRefs } from "#lib/server/assistant-model-refs.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export type ConsoleAssistantModelOption = {
  providerId: string
  modelId: string
  label: string
  contextLimit: number
  outputLimit: number
}

function modelKey(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}

export async function listConsoleAssistantModels(
  tenantId: string,
  personaName: string,
  matchedRoleIds: string[],
  options?: { bypassUserAccessChecks?: boolean },
): Promise<{ modelStrategy: "fixed" | "routed"; models: ConsoleAssistantModelOption[] }> {
  const bypassUserAccessChecks = options?.bypassUserAccessChecks === true

  const [persona] = await db()
    .select({
      modelStrategy: agentPersonaTable.modelStrategy,
      model: agentPersonaTable.model,
      routingRules: agentPersonaTable.routingRules,
    })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, personaName)))
    .limit(1)

  if (!persona || (persona.modelStrategy !== "fixed" && persona.modelStrategy !== "routed")) {
    return { modelStrategy: "fixed", models: [] }
  }

  const refs = collectPersonaModelRefs({
    modelStrategy: persona.modelStrategy,
    model: persona.model,
    routingRules: persona.routingRules ?? [],
  })

  const modelsDevData = await getModelsDevData()
  const seen = new Set<string>()
  const models: ConsoleAssistantModelOption[] = []

  const pausedModels = await EditionLimitState.pausedModelIds(tenantId)

  for (const resolved of refs) {
    const key = modelKey(resolved.providerId, resolved.modelId)
    if (seen.has(key)) continue
    seen.add(key)

    const [llmConfig] = await db()
      .select({ allowedRoleIds: llmConfigTable.allowedRoleIds })
      .from(llmConfigTable)
      .where(
        and(
          eq(llmConfigTable.tenantId, tenantId),
          eq(llmConfigTable.providerId, resolved.providerId),
          eq(llmConfigTable.modelId, resolved.modelId),
          eq(llmConfigTable.enabled, true),
          EditionLimitState.excludingModels(pausedModels),
        ),
      )
      .limit(1)

    if (!llmConfig) continue

    const allowedRoles = (llmConfig.allowedRoleIds ?? []) as string[]
    if (
      !bypassUserAccessChecks &&
      allowedRoles.length > 0 &&
      !allowedRoles.some((roleId) => matchedRoleIds.includes(roleId))
    ) {
      continue
    }

    const modelMeta = findModelInfo(modelsDevData, resolved.providerId, resolved.modelId)
    const limit = modelMeta?.limit ?? { context: 128000, output: 8192 }

    models.push({
      providerId: resolved.providerId,
      modelId: resolved.modelId,
      label: modelMeta?.name ?? resolved.modelId,
      contextLimit: limit.context,
      outputLimit: limit.output,
    })
  }

  return {
    modelStrategy: persona.modelStrategy as "fixed" | "routed",
    models,
  }
}

export function isConsoleAssistantModelAllowed(
  models: readonly ConsoleAssistantModelOption[],
  providerId: string,
  modelId: string,
): boolean {
  return models.some((model) => model.providerId === providerId && model.modelId === modelId)
}
