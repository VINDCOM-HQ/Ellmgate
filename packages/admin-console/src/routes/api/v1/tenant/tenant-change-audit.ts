import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"

export type TenantChangeAudit = {
  readonly forceLog: true
  readonly resource: "tenant"
  readonly resourceId: string
  readonly action: "tenant.enable" | "tenant.disable" | "tenant.update"
  readonly details: {
    readonly fields: readonly string[]
    readonly enabled?: { readonly from: boolean | null; readonly to: boolean }
  }
}

export async function readStoredTenantEnabled(tenantId: string): Promise<boolean | null> {
  const [row] = await db()
    .select({ enabled: tenantTable.enabled })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return typeof row?.enabled === "boolean" ? row.enabled : null
}

function actionFor(enabled: boolean | undefined): TenantChangeAudit["action"] {
  if (enabled === undefined) return "tenant.update"
  return enabled ? "tenant.enable" : "tenant.disable"
}

export function tenantChangeAudit(
  tenantId: string,
  change: Readonly<Record<string, unknown>>,
  enabledBefore: boolean | null | undefined,
): TenantChangeAudit {
  const enabled = typeof change.enabled === "boolean" ? change.enabled : undefined
  const fields = Object.keys(change)
    .filter((key) => change[key] !== undefined)
    .sort()
  return {
    forceLog: true,
    resource: "tenant",
    resourceId: tenantId,
    action: actionFor(enabled),
    details: {
      fields,
      ...(enabled === undefined ? {} : { enabled: { from: enabledBefore ?? null, to: enabled } }),
    },
  }
}
