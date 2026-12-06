import { desc, eq } from "drizzle-orm"
import { runInTenantRlsScope } from "#db"
import { tenantDataKeyRotationTable, tenantDataKeyTable } from "#schema"
import { tenantKeyRingReady } from "#lib/server/tenant-dek.ts"
import { rotationView, type RotationView } from "./progress"

export type TenantDataKeyRingStatus = {
  readonly activeVersion: number | null
  readonly rotation: RotationView | null
}

export async function tenantDataKeyRingStatus(tenantId: string): Promise<TenantDataKeyRingStatus> {
  if (!(await tenantKeyRingReady())) return { activeVersion: null, rotation: null }
  return runInTenantRlsScope(tenantId, async (tx) => {
    const [ring] = await tx
      .select({ activeVersion: tenantDataKeyTable.activeVersion })
      .from(tenantDataKeyTable)
      .where(eq(tenantDataKeyTable.tenantId, tenantId))
      .limit(1)
    const [latest] = await tx
      .select()
      .from(tenantDataKeyRotationTable)
      .where(eq(tenantDataKeyRotationTable.tenantId, tenantId))
      .orderBy(desc(tenantDataKeyRotationTable.startedAt))
      .limit(1)
    return { activeVersion: ring?.activeVersion ?? null, rotation: latest ? rotationView(latest) : null }
  })
}
