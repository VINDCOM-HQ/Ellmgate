import { and, eq, isNull, or, sql } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { agentPersonaTable, tenantTable } from "#schema"
import { applyPersonaPermissionDefaults, loadEnterprisePersonaDefaults } from "./enterprise-persona-defaults"
import { logger } from "./server-logger"
import { BuiltInPersonaSeeds } from "./built-in-persona-seeds"
import { GATEWAY_PERSONA_COLUMNS } from "./gateway-personas"
import { defaultToKeepWhenSeeding, type DefaultPersonaRow, type DefaultPersonaTenant } from "./default-persona"

type Transaction = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

async function readDefaultTenant(tx: Transaction, tenantId: string): Promise<DefaultPersonaTenant | undefined> {
  const [tenant] = await tx
    .select({
      defaultPersonaName: tenantTable.defaultPersonaName,
      consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName,
      disabledNativeAgents: tenantTable.disabledNativeAgents,
      defaultAgents: tenantTable.defaultAgents,
    })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return tenant ? { ...tenant, disabledNativeAgents: tenant.disabledNativeAgents ?? [] } : undefined
}

async function keepEffectiveDefault(
  tx: Transaction,
  tenantId: string,
  existing: readonly DefaultPersonaRow[],
  seeded: readonly DefaultPersonaRow[],
): Promise<void> {
  const tenant = await readDefaultTenant(tx, tenantId)
  if (!tenant) return
  const kept = defaultToKeepWhenSeeding(tenant, existing, seeded)
  if (kept === undefined) return
  await tx
    .update(tenantTable)
    .set({ defaultPersonaName: kept })
    .where(
      and(
        eq(tenantTable.id, tenantId),
        or(isNull(tenantTable.defaultPersonaName), eq(tenantTable.defaultPersonaName, "")),
      ),
    )
  logger.info("kept the organisation default agent while restoring built-in personas", { tenantId, kept })
}

export namespace BuiltInPersonas {
  export async function ensure(tenantId: string): Promise<string[]> {
    const contributions = await loadEnterprisePersonaDefaults()
    return withTenantDbTransaction(tenantId, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`built-in-personas:${tenantId}`}, 0))`)
      const present = await tx
        .select(GATEWAY_PERSONA_COLUMNS)
        .from(agentPersonaTable)
        .where(eq(agentPersonaTable.tenantId, tenantId))
      const names = new Set(present.map((row) => row.name))
      const missing = BuiltInPersonaSeeds.seeds(tenantId).filter((seed) => !names.has(seed.name))
      if (missing.length === 0) return []
      const seeded = await tx
        .insert(agentPersonaTable)
        .values(
          missing.map((seed) => ({
            ...seed,
            permission: applyPersonaPermissionDefaults(seed.name, seed.permission ?? {}, contributions),
          })),
        )
        .returning(GATEWAY_PERSONA_COLUMNS)
      await keepEffectiveDefault(tx, tenantId, present, seeded)
      return missing.map((seed) => seed.name)
    })
  }

  export async function ensureForAllTenants(): Promise<void> {
    const tenants = await db().select({ id: tenantTable.id }).from(tenantTable)
    for (const tenant of tenants) {
      const restored = await ensure(tenant.id)
      if (restored.length > 0) logger.info("restored missing built-in personas", { tenantId: tenant.id, restored })
    }
  }
}
