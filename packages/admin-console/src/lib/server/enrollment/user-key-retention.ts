import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, inArray, lt, ne, sql } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { enrollmentUserKeyTable, tenantTable } from "#schema"
import { systemActor } from "./user-key-audit"
import { closeUserKeysInTx } from "./user-key-revocation"

export const CLOSED_USER_KEY_RETENTION_DAYS = 90

const DAY_MS = 86_400_000

async function dormantKeyIds(tenantId: string, dormantDays: number, now: Date, limit: number): Promise<string[]> {
  const t = enrollmentUserKeyTable
  const cutoff = new Date(now.getTime() - dormantDays * DAY_MS)
  const rows = await db()
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.tenantId, tenantId),
        eq(t.status, "active"),
        sql`COALESCE(${t.lastSeenAt}, ${t.createdAt}) < ${cutoff.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(sql`COALESCE(${t.lastSeenAt}, ${t.createdAt})`)
    .limit(limit)
  return rows.map((row) => row.id)
}

export async function expireDormantUserKeysBatch(limit: number, now: Date = new Date(nowMs())): Promise<number> {
  const tenants = await db()
    .select({ id: tenantTable.id, dormantDays: tenantTable.userKeyDormantDays })
    .from(tenantTable)
  let expired = 0
  for (const tenant of tenants) {
    const ids = await dormantKeyIds(tenant.id, tenant.dormantDays, now, limit - expired)
    if (ids.length === 0) continue
    const closed = await withTenantDbTransaction(tenant.id, (tx) =>
      closeUserKeysInTx(tx, {
        tenantId: tenant.id,
        filter:
          and(
            inArray(enrollmentUserKeyTable.id, ids),
            sql`COALESCE(${enrollmentUserKeyTable.lastSeenAt}, ${enrollmentUserKeyTable.createdAt}) < ${new Date(now.getTime() - tenant.dormantDays * DAY_MS).toISOString()}::timestamptz`,
          ) ?? inArray(enrollmentUserKeyTable.id, ids),
        status: "expired",
        reason: "dormant",
        actor: systemActor(null),
        closedBy: null,
        now,
        details: { dormantDays: tenant.dormantDays },
      }),
    )
    expired += closed.length
    if (expired >= limit) break
  }
  return expired
}

export async function purgeClosedUserKeysBatch(limit: number, now: Date = new Date(nowMs())): Promise<number> {
  const t = enrollmentUserKeyTable
  const cutoff = new Date(now.getTime() - CLOSED_USER_KEY_RETENTION_DAYS * DAY_MS)
  const candidates = await db()
    .select({ id: t.id })
    .from(t)
    .where(and(ne(t.status, "active"), lt(t.closedAt, cutoff)))
    .orderBy(t.closedAt)
    .limit(limit)
  if (candidates.length === 0) return 0
  const removed = await db()
    .delete(t)
    .where(
      and(
        inArray(
          t.id,
          candidates.map((row) => row.id),
        ),
        ne(t.status, "active"),
      ),
    )
    .returning({ id: t.id })
  return removed.length
}
