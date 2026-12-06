import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { sql } from "drizzle-orm"
import { z } from "zod"
import { withSystemRlsBypass } from "#db"
import { sessionExportTable } from "#schema"
import { logger } from "#lib/server/server-logger.ts"
import { auditSystemEvent } from "./audit"

export const SESSION_EXPORT_PURGE_GRACE_DAYS = 7
export const SESSION_EXPORT_PURGE_INTERVAL_MS = 60 * 60 * 1000
export const SESSION_EXPORT_PURGE_BATCH_SIZE = 500
export const SESSION_EXPORT_PURGE_MAX_BATCHES = 100

const state: { intervalId: ReturnType<typeof setInterval> | null; running: boolean } = {
  intervalId: null,
  running: false,
}

const PurgedRowSchema = z.object({ id: z.string(), tenant_id: z.string(), origin: z.string() })
type PurgedRow = z.infer<typeof PurgedRowSchema>

export async function purgeSessionExportBatch(limit: number = SESSION_EXPORT_PURGE_BATCH_SIZE): Promise<PurgedRow[]> {
  const t = sessionExportTable
  const grace = sql.raw(`interval '${Math.trunc(SESSION_EXPORT_PURGE_GRACE_DAYS)} days'`)
  return withSystemRlsBypass(async (tx) => {
    const deleted = await tx.execute(sql`
      DELETE FROM ${t}
      WHERE ${t.id} IN (
        SELECT ${t.id} FROM ${t}
        WHERE ${t.legalHold} = false
          AND (${t.expiresAt} < ${sqlNow()} - ${grace} OR ${t.revokedAt} < ${sqlNow()} - ${grace})
        ORDER BY ${t.expiresAt}
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING ${t.id} AS id, ${t.tenantId} AS tenant_id, ${t.origin} AS origin
    `)
    return z.array(PurgedRowSchema).parse(Array.from(deleted))
  })
}

function countByTenant(rows: readonly PurgedRow[]): Map<string, number> {
  return rows.reduce(
    (counts, row) => new Map(counts).set(row.tenant_id, (counts.get(row.tenant_id) ?? 0) + 1),
    new Map<string, number>(),
  )
}

export async function purgeExpiredSessionExports(
  purgeBatch: (limit: number) => Promise<PurgedRow[]> = purgeSessionExportBatch,
): Promise<number> {
  const purged: PurgedRow[] = []
  for (let batch = 0; batch < SESSION_EXPORT_PURGE_MAX_BATCHES; batch += 1) {
    const rows = await purgeBatch(SESSION_EXPORT_PURGE_BATCH_SIZE)
    purged.push(...rows)
    if (rows.length < SESSION_EXPORT_PURGE_BATCH_SIZE) break
  }
  for (const [tenantId, count] of countByTenant(purged)) {
    await auditSystemEvent({ tenantId, action: "purge", details: { count, reason: "expired_or_revoked" } })
  }
  return purged.length
}

async function runPurge(): Promise<void> {
  if (state.running) return
  state.running = true
  try {
    const purged = await purgeExpiredSessionExports()
    if (purged > 0) logger.info("session export purge completed", { purged })
  } catch (error) {
    logger.error("session export purge failed", { error: error })
  } finally {
    state.running = false
  }
}

export function startSessionExportPurgeScheduler(): void {
  if (process.env.SESSION_EXPORT_PURGE_ENABLED === "false") return
  if (state.intervalId) return
  void runPurge()
  state.intervalId = setInterval(() => void runPurge(), SESSION_EXPORT_PURGE_INTERVAL_MS)
}

export function stopSessionExportPurgeScheduler(): void {
  if (state.intervalId) clearInterval(state.intervalId)
  state.intervalId = null
}
