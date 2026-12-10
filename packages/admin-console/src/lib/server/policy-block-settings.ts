import { eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { policyBlockSettingsTable, tenantTable } from "#schema"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { logger } from "#lib/server/server-logger.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type SettingsRow = typeof policyBlockSettingsTable.$inferSelect

export type PolicyBlockView = PolicyBlock.Settings & { readonly updatedAt: string | null }

export type SavedPolicyBlockSettings = {
  readonly before: PolicyBlockView
  readonly after: PolicyBlockView
}

export function settingsFromRow(row: SettingsRow | undefined): PolicyBlock.Settings {
  if (!row) return PolicyBlock.DEFAULTS
  const parsed = PolicyBlock.Settings.safeParse({
    default: row.defaultMode,
    allowPolicyOverride: row.allowPolicyOverride,
    perTurnLimit: row.perTurnLimit,
    perSessionLimit: row.perSessionLimit,
  })
  if (parsed.success) return parsed.data
  logger.warn("stored policy block settings are not valid; the defaults are delivered", { tenantId: row.tenantId })
  return PolicyBlock.DEFAULTS
}

export function viewFromRow(row: SettingsRow | undefined): PolicyBlockView {
  return { ...settingsFromRow(row), updatedAt: row ? row.updatedAt.toISOString() : null }
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<SettingsRow | undefined> {
  const [row] = await tx
    .select()
    .from(policyBlockSettingsTable)
    .where(eq(policyBlockSettingsTable.tenantId, tenantId))
    .limit(1)
  return row
}

export async function loadPolicyBlockSettings(tenantId: string): Promise<PolicyBlockView> {
  return viewFromRow(await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId)))
}

export async function loadManagedPolicyBlock(tenantId: string): Promise<PolicyBlock.Managed> {
  return settingsFromRow(await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId)))
}

export async function savePolicyBlockSettings(
  tenantId: string,
  update: PolicyBlock.Update,
  updatedBy: string | null,
): Promise<SavedPolicyBlockSettings> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    const next = PolicyBlock.Settings.parse({ ...settingsFromRow(existing), ...update })
    const values = {
      defaultMode: next.default,
      allowPolicyOverride: next.allowPolicyOverride,
      perTurnLimit: next.perTurnLimit,
      perSessionLimit: next.perSessionLimit,
      updatedBy,
    }
    await tx
      .insert(policyBlockSettingsTable)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({ target: policyBlockSettingsTable.tenantId, set: { ...values, updatedAt: new Date() } })
    await tx
      .update(tenantTable)
      .set({ updatedAt: sql`now()` })
      .where(eq(tenantTable.id, tenantId))
    const saved = await selectRow(tx, tenantId)
    if (!saved) throw new Error("Policy block settings were not saved")
    return { before: viewFromRow(existing), after: viewFromRow(saved) }
  })
}
