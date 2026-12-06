import { eq } from "drizzle-orm"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { toModelLimit } from "#lib/server/model-limits.ts"

export const CATALOGUED_MODEL_ID = "gpt-limit-catalogued"
export const UNKNOWN_MODEL_ID = "gpt-limit-unknown"
export const CATALOGUED_LIMIT = { context: 8192, output: 2048 }

type FixtureCatalogue = Record<string, { models: Record<string, { limit?: unknown }> }>

export const MODEL_LIMIT_CATALOGUE: FixtureCatalogue = {
  openai: { models: { [CATALOGUED_MODEL_ID]: { limit: CATALOGUED_LIMIT } } },
}

export function modelsDevFixture<T extends object>(actual: T) {
  return {
    ...actual,
    getModelsDevData: async () => MODEL_LIMIT_CATALOGUE,
    findModelLimit: (data: FixtureCatalogue, providerId: string, modelId: string) =>
      toModelLimit(data[providerId]?.models[modelId]),
  }
}

export async function seedModelLimitTenant(tenantId: string, slug: string): Promise<void> {
  const { db } = await import("#db")
  const { tenantTable, llmConfigTable } = await import("#schema")
  const { encryptTenantField } = await import("#lib/server/secret-fields.ts")
  await db().delete(tenantTable).where(eq(tenantTable.id, tenantId))
  await db()
    .insert(tenantTable)
    .values({
      id: tenantId,
      name: "Model Limit Test Tenant",
      slug,
      entraDirectoryId: tenantId,
      idpDirectoryId: tenantId,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
  const providerConfigEnc = await encryptTenantField({ authType: "local" }, tenantId, "llm_config.provider_config")
  await db()
    .insert(llmConfigTable)
    .values(
      [CATALOGUED_MODEL_ID, UNKNOWN_MODEL_ID].map((modelId) => ({
        tenantId,
        providerId: "openai",
        modelId,
        enabled: true,
        providerConfigEnc,
      })),
    )
}

export async function removeModelLimitTenant(tenantId: string): Promise<void> {
  const { db } = await import("#db")
  const { tenantTable } = await import("#schema")
  await db().delete(tenantTable).where(eq(tenantTable.id, tenantId))
}
