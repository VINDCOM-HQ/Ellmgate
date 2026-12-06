import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { sql } from "drizzle-orm"
import { db } from "#db"
import { gatewayRequestLogTable } from "#schema"
import { logger } from "./server-logger"

export const GATEWAY_REQUEST_LOG_PURGE_INTERVAL_MS = 60 * 60 * 1000
export const GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE = 5_000
export const GATEWAY_REQUEST_LOG_PURGE_MAX_BATCHES = 200

const state: { intervalId: ReturnType<typeof setInterval> | null; running: boolean } = {
  intervalId: null,
  running: false,
}

export async function purgeExpiredGatewayRequestLogBatch(
  limit: number = GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE,
): Promise<number> {
  const t = gatewayRequestLogTable
  const deleted = await db().execute(sql`
    DELETE FROM ${t}
    WHERE ${t.id} IN (
      SELECT ${t.id} FROM ${t}
      WHERE ${t.retentionExpiresAt} < ${sqlNow()}
      ORDER BY ${t.retentionExpiresAt}
      LIMIT ${limit}
    )
    RETURNING ${t.id}
  `)
  return Array.isArray(deleted) ? deleted.length : 0
}

export async function purgeExpiredGatewayRequestLogs(
  purgeBatch: (limit: number) => Promise<number> = purgeExpiredGatewayRequestLogBatch,
): Promise<number> {
  let total = 0
  for (let batch = 0; batch < GATEWAY_REQUEST_LOG_PURGE_MAX_BATCHES; batch += 1) {
    const deleted = await purgeBatch(GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE)
    total += deleted
    if (deleted < GATEWAY_REQUEST_LOG_PURGE_BATCH_SIZE) break
  }
  return total
}

async function runPurge(): Promise<void> {
  if (state.running) return
  state.running = true
  try {
    const purged = await purgeExpiredGatewayRequestLogs()
    if (purged > 0) logger.info("gateway request log retention purge completed", { purged })
  } catch (error) {
    logger.error("gateway request log retention purge failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    state.running = false
  }
}

export function startGatewayRequestLogPurgeScheduler(): void {
  if (process.env.GATEWAY_REQUEST_LOG_PURGE_ENABLED === "false") return
  if (state.intervalId) return
  void runPurge()
  state.intervalId = setInterval(() => void runPurge(), GATEWAY_REQUEST_LOG_PURGE_INTERVAL_MS)
}

export function stopGatewayRequestLogPurgeScheduler(): void {
  if (state.intervalId) clearInterval(state.intervalId)
  state.intervalId = null
}
