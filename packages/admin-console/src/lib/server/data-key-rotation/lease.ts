import { now } from "@vindcom/admin-console-core/clock"
import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, eq, isNull, lt, lte, or } from "drizzle-orm"
import { withSystemRlsBypass } from "#db"
import { tenantDataKeyRotationTable } from "#schema"
import type { RotationRow } from "./progress"

const t = tenantDataKeyRotationTable

function leaseUntil(leaseMs: number): Date {
  return new Date(now().getTime() + leaseMs)
}

export async function claimRotationLease(
  rotationId: string,
  workerId: string,
  leaseMs: number,
): Promise<RotationRow | null> {
  const [row] = await withSystemRlsBypass((tx) =>
    tx
      .update(t)
      .set({ leaseOwner: workerId, leaseExpiresAt: leaseUntil(leaseMs), updatedAt: sqlNow() })
      .where(
        and(eq(t.id, rotationId), eq(t.status, "running"), or(isNull(t.leaseOwner), lt(t.leaseExpiresAt, sqlNow()))),
      )
      .returning(),
  )
  return row ?? null
}

export async function renewRotationLease(rotationId: string, workerId: string, leaseMs: number): Promise<boolean> {
  const renewed = await withSystemRlsBypass((tx) =>
    tx
      .update(t)
      .set({ leaseExpiresAt: leaseUntil(leaseMs) })
      .where(and(eq(t.id, rotationId), eq(t.status, "running"), eq(t.leaseOwner, workerId)))
      .returning({ id: t.id }),
  )
  return renewed.length > 0
}

export async function dueRotationIds(limit: number): Promise<string[]> {
  const rows = await withSystemRlsBypass((tx) =>
    tx
      .select({ id: t.id })
      .from(t)
      .where(
        and(
          eq(t.status, "running"),
          lte(t.nextRunAt, sqlNow()),
          or(isNull(t.leaseOwner), lt(t.leaseExpiresAt, sqlNow())),
        ),
      )
      .limit(limit),
  )
  return rows.map((row) => row.id)
}
