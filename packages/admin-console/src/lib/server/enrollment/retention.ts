import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { sql } from "drizzle-orm"
import { db } from "#db"
import { enrollmentActivationTable, userCredentialEventTable } from "#schema"
import { logger } from "#lib/server/server-logger.ts"
import { startCloneDetectionScheduler, stopCloneDetectionScheduler } from "./clone-detection"
import { purgeStaleGatewayHeartbeatsBatch } from "./gateway-device-heartbeat"
import { expireDormantUserKeysBatch, purgeClosedUserKeysBatch } from "./user-key-retention"
import { FEED_OVERLAP_SECONDS, MAX_SINCE_AGE_SECONDS } from "./revocation-feed-v2"

export const ACTIVATION_ADDRESS_RETENTION_DAYS = 90
export const CLOSED_ACTIVATION_RETENTION_DAYS = 90
export const ENROLLMENT_RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000
export const ENROLLMENT_RETENTION_BATCH_SIZE = 1_000
export const ENROLLMENT_RETENTION_MAX_BATCHES = 100
export const CREDENTIAL_EVENT_RETENTION_SECONDS = MAX_SINCE_AGE_SECONDS + FEED_OVERLAP_SECONDS

const state: { intervalId: ReturnType<typeof setInterval> | null; running: boolean } = {
  intervalId: null,
  running: false,
}

function affected(result: unknown): number {
  return Array.isArray(result) ? result.length : 0
}

export async function clearExpiredActivationAddressesBatch(limit = ENROLLMENT_RETENTION_BATCH_SIZE): Promise<number> {
  const t = enrollmentActivationTable
  const result = await db().execute(sql`
    UPDATE ${t} SET "ip_address" = NULL
    WHERE ${t.id} IN (
      SELECT ${t.id} FROM ${t}
      WHERE ${t.ipAddress} IS NOT NULL
        AND ${t.createdAt} < ${sqlNow()} - make_interval(days => ${ACTIVATION_ADDRESS_RETENTION_DAYS})
      ORDER BY ${t.createdAt}
      LIMIT ${limit}
    )
    RETURNING ${t.id}
  `)
  return affected(result)
}

export async function purgeClosedActivationsBatch(limit = ENROLLMENT_RETENTION_BATCH_SIZE): Promise<number> {
  const t = enrollmentActivationTable
  const result = await db().execute(sql`
    DELETE FROM ${t}
    WHERE ${t.id} IN (
      SELECT ${t.id} FROM ${t}
      WHERE ${t.status} IN ('revoked', 'unenrolled')
        AND COALESCE(${t.revokedAt}, ${t.unenrolledAt})
          < ${sqlNow()} - make_interval(days => ${CLOSED_ACTIVATION_RETENTION_DAYS})
      ORDER BY COALESCE(${t.revokedAt}, ${t.unenrolledAt})
      LIMIT ${limit}
    )
    RETURNING ${t.id}
  `)
  return affected(result)
}

export async function purgeExpiredCredentialEventsBatch(limit = ENROLLMENT_RETENTION_BATCH_SIZE): Promise<number> {
  const t = userCredentialEventTable
  const result = await db().execute(sql`
    DELETE FROM ${t}
    WHERE ${t.id} IN (
      SELECT ${t.id} FROM ${t}
      WHERE ${t.occurredAt} < ${sqlNow()} - make_interval(secs => ${CREDENTIAL_EVENT_RETENTION_SECONDS})
      ORDER BY ${t.occurredAt}
      LIMIT ${limit}
    )
    RETURNING ${t.id}
  `)
  return affected(result)
}

export async function drainInBatches(batch: (limit: number) => Promise<number>): Promise<number> {
  let total = 0
  for (let index = 0; index < ENROLLMENT_RETENTION_MAX_BATCHES; index += 1) {
    const count = await batch(ENROLLMENT_RETENTION_BATCH_SIZE)
    total += count
    if (count < ENROLLMENT_RETENTION_BATCH_SIZE) break
  }
  return total
}

export type RetentionResult = {
  readonly addressesCleared: number
  readonly activationsPurged: number
  readonly userKeysExpired: number
  readonly userKeysPurged: number
  readonly heartbeatsPurged: number
  readonly credentialEventsPurged: number
}

export async function runEnrollmentRetention(): Promise<RetentionResult> {
  const addressesCleared = await drainInBatches(clearExpiredActivationAddressesBatch)
  const userKeysExpired = await drainInBatches((limit) => expireDormantUserKeysBatch(limit))
  const activationsPurged = await drainInBatches(purgeClosedActivationsBatch)
  const userKeysPurged = await drainInBatches((limit) => purgeClosedUserKeysBatch(limit))
  const heartbeatsPurged = await drainInBatches(purgeStaleGatewayHeartbeatsBatch)
  const credentialEventsPurged = await drainInBatches(purgeExpiredCredentialEventsBatch)
  return {
    addressesCleared,
    activationsPurged,
    userKeysExpired,
    userKeysPurged,
    heartbeatsPurged,
    credentialEventsPurged,
  }
}

async function runOnce(): Promise<void> {
  if (state.running) return
  state.running = true
  try {
    const result = await runEnrollmentRetention()
    if (Object.values(result).some((count) => count > 0)) {
      logger.info("enrolment retention completed", result)
    }
  } catch (error) {
    logger.error("enrolment retention failed", { error: error instanceof Error ? error.message : String(error) })
  } finally {
    state.running = false
  }
}

export function startEnrollmentRetentionScheduler(): void {
  if (process.env.ENROLLMENT_RETENTION_ENABLED === "false") return
  if (state.intervalId) return
  void runOnce()
  state.intervalId = setInterval(() => void runOnce(), ENROLLMENT_RETENTION_INTERVAL_MS)
  startCloneDetectionScheduler()
}

export function stopEnrollmentRetentionScheduler(): void {
  if (state.intervalId) clearInterval(state.intervalId)
  state.intervalId = null
  stopCloneDetectionScheduler()
}
