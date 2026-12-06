import { sql } from "drizzle-orm"
import { db } from "#db"

export function readLockAcquired(rows: unknown): boolean {
  if (!Array.isArray(rows) || rows.length === 0) return false
  const first: unknown = rows[0]
  if (!first || typeof first !== "object") return false
  return (first as Record<string, unknown>).locked === true
}

export async function withAdvisoryXactLock(key: number, run: () => Promise<void>): Promise<boolean> {
  return db().transaction(async (tx) => {
    const rows = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(${key}::bigint) AS locked`)
    if (!readLockAcquired(rows)) return false
    await run()
    return true
  })
}
