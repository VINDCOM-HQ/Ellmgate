import { eq } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable, roleTable } from "#schema"
import { filterAgentCatalogModels } from "#lib/agent-catalog-model-utils.ts"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"
import { getModelsDevData, findModelInfo, findModelLimit, findProviderInfo } from "#lib/server/models-dev.ts"
import { inCreationOrder, providerDefaultModelId } from "#lib/server/provider-default-model.ts"
import { configuredModelLimit, FALLBACK_GATEWAY_MODEL_LIMIT } from "#lib/server/model-limits.ts"
import { effectiveInputModalities, withInputModalities } from "#lib/server/model-input-modalities.ts"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { matchRolesForTenantSubject } from "#lib/server/subject-role-resolution.ts"
import { modelsWithUsableCredentials } from "#lib/provider-auth.ts"
import { ProviderAuthTypeSchema, type ProviderAuthType } from "@vindcom/platform-core/schemas/llm-config"

export async function buildChatProviders(
  tenantId: string,
  userGroups: string[],
  idpUserId?: string,
): Promise<GatewayCatalogueApi.ChatProvider[]> {
  const [llmConfigs, roles, modelsDevData] = await Promise.all([
    db().select().from(llmConfigTable).where(eq(llmConfigTable.tenantId, tenantId)),
    db().select().from(roleTable).where(eq(roleTable.tenantId, tenantId)),
    getModelsDevData(),
  ])

  const matchedRoles = await matchRolesForTenantSubject({
    tenantId,
    subjectId: idpUserId ?? null,
    groups: userGroups,
    roles,
  })
  const matchedRoleIds = matchedRoles.map((r) => r.id)

  const effectiveConfigs = await EditionLimitState.withoutPausedModels(tenantId, llmConfigs)

  const llmConfigsDecrypted = await Promise.all(
    inCreationOrder(effectiveConfigs).map(async (m) => ({
      ...m,
      providerConfig: await readTenantField<Record<string, unknown>>(
        m.providerConfigEnc,
        tenantId,
        {},
        "llm_config.provider_config",
      ),
    })),
  )

  const enabledModels = filterAgentCatalogModels(
    modelsWithUsableCredentials(
      llmConfigsDecrypted,
      (m) => m.providerConfig ?? {},
      (config) => Boolean(config.apiKey),
    ).filter((m) => {
      const allowed = (m.allowedRoleIds ?? []) as string[]
      if (allowed.length === 0) return true
      return allowed.some((rid) => matchedRoleIds.includes(rid))
    }),
  )

  const providerMap = new Map<string, typeof enabledModels>()
  for (const m of enabledModels) {
    const existing = providerMap.get(m.providerId) ?? []
    existing.push(m)
    providerMap.set(m.providerId, existing)
  }

  const authTypes = idpUserId ? buildAuthTypes(llmConfigsDecrypted) : new Map<string, ProviderAuthType>()

  return Array.from(providerMap.entries()).flatMap(([providerId, models]) => {
    const modelIds = models.map((m) => m.modelId)
    const defaultModelId = providerDefaultModelId(modelsDevData, providerId, modelIds)
    if (defaultModelId === undefined) return []
    return [
      GatewayCatalogueApi.ChatProvider.parse({
        id: providerId,
        name: findProviderInfo(modelsDevData, providerId)?.name ?? providerId,
        models: Object.fromEntries(
          models.map((m) => {
            const limit = configuredModelLimit(
              m.providerId,
              m.providerConfig,
              findModelLimit(modelsDevData, m.providerId, m.modelId),
            ) ?? FALLBACK_GATEWAY_MODEL_LIMIT
            const info = findModelInfo(modelsDevData, m.providerId, m.modelId)
            return [
              m.modelId,
              withInputModalities(
                {
                  id: m.modelId,
                  name: info?.name ?? m.modelId,
                  limit: { context: limit.context, output: limit.output },
                },
                effectiveInputModalities(m.modelOptions, info),
              ),
            ]
          }),
        ),
        defaultModelId,
        authType: authTypes.get(providerId) ?? null,
      }),
    ]
  })
}

function buildAuthTypes(
  llmConfigsDecrypted: Array<{ enabled: boolean; providerId: string; providerConfig: Record<string, unknown> | null }>,
): Map<string, ProviderAuthType> {
  return new Map(
    llmConfigsDecrypted
      .filter((m) => m.enabled)
      .flatMap((m) => {
        const authType = ProviderAuthTypeSchema.safeParse(m.providerConfig?.authType ?? "api_key")
        return authType.success ? [[m.providerId, authType.data] as const] : []
      }),
  )
}
