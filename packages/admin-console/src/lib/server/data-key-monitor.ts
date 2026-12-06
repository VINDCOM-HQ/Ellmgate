import { nowMs } from "@vindcom/admin-console-core/clock"
import { db } from "#db"
import { tenantDataKeyTable } from "#schema"
import { auditLogKeyRotationOverdue } from "./audit"
import { cryptoPeriodStatus, dataKeyCryptoPeriodDays } from "./crypto-period"

export async function auditOverdueDataKeys(now: number = nowMs()): Promise<number> {
  const periodDays = dataKeyCryptoPeriodDays()

  const rows = await db()
    .select({
      tenantId: tenantDataKeyTable.tenantId,
      createdAt: tenantDataKeyTable.createdAt,
      rotatedAt: tenantDataKeyTable.rotatedAt,
    })
    .from(tenantDataKeyTable)

  let overdue = 0
  for (const row of rows) {
    const lastRotated = row.rotatedAt ?? row.createdAt
    const status = cryptoPeriodStatus(lastRotated, periodDays, now)
    if (!status.overdue || status.ageDays === null) continue
    overdue += 1
    await auditLogKeyRotationOverdue({
      tenantId: row.tenantId,
      ageDays: status.ageDays,
      periodDays,
      lastRotated,
    })
  }
  return overdue
}
