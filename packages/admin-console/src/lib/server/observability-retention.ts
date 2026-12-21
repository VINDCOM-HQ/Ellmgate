import { nowMs } from "@vindcom/admin-console-core/clock"
import {
  SYSTEM_AUDIT_ACTOR_ID,
  SystemAuditSubject,
  systemAuditDetails,
} from "@vindcom/admin-console-core/system-audit-actor"
import { eq, sql, type SQL } from "drizzle-orm"
import { db } from "#db"
import {
  applicationLogTable,
  auditIngestReceiptTable,
  auditTrailTable,
  mcpToolCallCaptureTable,
  integrationObservedClientToolTable,
  tenantTable,
  traceSpanTable,
} from "#schema"
import { ObservabilityRetention } from "@vindcom/platform-core/schemas/observability-retention"
import { readLockAcquired } from "./advisory-lock"
import { loadAllRetentionRows, policyFromRow, type RetentionRow } from "./observability-retention-policy"
import { summariseAuthFailureWindows } from "./audit-auth-failure-sampling"
import { logger } from "./server-logger"
import { withTelemetrySystemDb } from "./telemetry-system-db"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import { OBSERVED_CLIENT_TOOL_RETENTION_DAYS } from "#lib/server/integration-observed-client-tools.ts"

export const OBSERVABILITY_RETENTION_INTERVAL_MS = 60 * 60 * 1000
export const OBSERVABILITY_RETENTION_BATCH_SIZE = 5_000
export const OBSERVABILITY_RETENTION_MAX_BATCHES = 200
export const OBSERVABILITY_RETENTION_ADVISORY_LOCK_KEY = 7_340_219_207
export const RETENTION_ACTOR_EMAIL = "observability-retention"

const DAY_MS = 86_400_000

export type RetentionTable =
  | "application_log"
  | "trace_span"
  | "audit_trail"
  | "audit_ingest_receipt"
  | "mcp_tool_call_capture"
  | "integration_observed_client_tool"

export interface RetentionTarget {
  readonly table: RetentionTable
  readonly tenantId: string | null
  readonly before: Date
}

export interface PurgeTally {
  readonly table: RetentionTable
  readonly tenantId: string | null
  readonly deleted: number
}

export type RetentionOutcome = { kind: "locked"; tallies: PurgeTally[] } | { kind: "swept"; tallies: PurgeTally[] }

type Tx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]

function cutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS)
}

export function planRetentionTargets(
  now: Date,
  tenantIds: readonly string[],
  rows: readonly RetentionRow[],
): RetentionTarget[] {
  const byTenant = new Map(rows.map((row) => [row.tenantId, row]))
  const perTenant = tenantIds.flatMap((tenantId): RetentionTarget[] => {
    const policy = policyFromRow(byTenant.get(tenantId))
    const auditBefore = cutoff(now, Math.max(policy.auditTrailDays, ObservabilityRetention.LIMITS.auditTrailMinDays))
    return [
      { table: "application_log", tenantId, before: cutoff(now, policy.applicationLogDays) },
      { table: "trace_span", tenantId, before: cutoff(now, policy.traceSpanDays) },
      { table: "audit_trail", tenantId, before: auditBefore },
      { table: "audit_ingest_receipt", tenantId, before: auditBefore },
      { table: "mcp_tool_call_capture", tenantId, before: now },
      { table: "integration_observed_client_tool", tenantId, before: cutoff(now, OBSERVED_CLIENT_TOOL_RETENTION_DAYS) },
    ]
  })
  const systemLogDays = rows.reduce(
    (max, row) => Math.max(max, row.applicationLogDays),
    rows.length > 0 ? 0 : ObservabilityRetention.DEFAULTS.applicationLogDays,
  )
  return [...perTenant, { table: "application_log", tenantId: null, before: cutoff(now, systemLogDays) }]
}

function tenantMatch(column: SQL, tenantId: string | null): SQL {
  return tenantId === null ? sql`${column} IS NULL` : sql`${column} = ${tenantId}`
}

export function purgeBatchSql(target: RetentionTarget, limit: number): SQL {
  const before = target.before.toISOString()
  if (target.table === "integration_observed_client_tool") {
    const t = integrationObservedClientToolTable
    return sql`
      DELETE FROM ${t} WHERE (${t.tenantId}, ${t.integrationAccessKeyId}, ${t.name}) IN (
        SELECT ${t.tenantId}, ${t.integrationAccessKeyId}, ${t.name} FROM ${t}
        WHERE ${tenantMatch(sql`${t.tenantId}`, target.tenantId)} AND ${t.lastSeenAt} < ${before}::timestamptz
        ORDER BY ${t.lastSeenAt}
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING ${t.integrationAccessKeyId}
    `
  }
  if (target.table === "application_log") {
    const t = applicationLogTable
    return sql`
      DELETE FROM ${t} WHERE ${t.id} IN (
        SELECT ${t.id} FROM ${t}
        WHERE ${tenantMatch(sql`${t.tenantId}`, target.tenantId)} AND ${t.timestamp} < ${before}::timestamptz
        ORDER BY ${t.timestamp}
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING ${t.id}
    `
  }
  if (target.table === "trace_span") {
    const t = traceSpanTable
    return sql`
      DELETE FROM ${t} WHERE ${t.id} IN (
        SELECT ${t.id} FROM ${t}
        WHERE ${tenantMatch(sql`${t.tenantId}`, target.tenantId)} AND ${t.startTime} < ${before}::timestamptz
        ORDER BY ${t.startTime}
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING ${t.id}
    `
  }
  if (target.table === "mcp_tool_call_capture") {
    const t = mcpToolCallCaptureTable
    return sql`
      DELETE FROM ${t} WHERE ${t.id} IN (
        SELECT ${t.id} FROM ${t}
        WHERE ${tenantMatch(sql`${t.tenantId}`, target.tenantId)} AND ${t.retentionExpiresAt} < ${before}::timestamptz
        ORDER BY ${t.retentionExpiresAt}
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING ${t.id}
    `
  }
  if (target.table === "audit_ingest_receipt") {
    const t = auditIngestReceiptTable
    return sql`
      DELETE FROM ${t} WHERE (${t.tenantId}, ${t.route}, ${t.idempotencyKey}) IN (
        SELECT ${t.tenantId}, ${t.route}, ${t.idempotencyKey} FROM ${t}
        WHERE ${tenantMatch(sql`${t.tenantId}`, target.tenantId)} AND ${t.createdAt} < ${before}::timestamptz
        ORDER BY ${t.createdAt}
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING ${t.tenantId}
    `
  }
  const t = auditTrailTable
  return sql`
    DELETE FROM ${t} WHERE ${t.id} IN (
      SELECT expired.id FROM audit_trail expired
      WHERE ${tenantMatch(sql`expired.tenant_id`, target.tenantId)}
        AND expired.created_at < ${before}::timestamptz
        AND (
          expired.chain_seq IS NULL
          OR expired.chain_seq < COALESCE((
            SELECT min(kept.chain_seq) FROM audit_trail kept
            WHERE kept.tenant_id = expired.tenant_id
              AND kept.chain_seq IS NOT NULL
              AND kept.created_at >= ${before}::timestamptz
          ), 9223372036854775807)
        )
      ORDER BY expired.chain_seq NULLS FIRST, expired.created_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING ${t.id}
  `
}

function siemAccounted(table: RetentionTable): boolean {
  return table === "application_log" || table === "audit_trail"
}

export function purgeWithSiemAccountingSql(target: RetentionTarget, limit: number): SQL {
  const purge = purgeBatchSql(target, limit)
  if (!target.tenantId || !siemAccounted(target.table)) return purge
  const acknowledgment = target.table === "application_log" ? sql`ack.log_id` : sql`ack.audit_id`
  const includeLogs = target.table === "application_log" ? sql`AND config.allow_operational_log_export` : sql``
  return sql`
    WITH deleted AS (${purge}), accounted AS (
      UPDATE siem_export_state state SET retention_lost_count = state.retention_lost_count + (
        SELECT count(*) FROM deleted WHERE NOT EXISTS (
          SELECT 1 FROM siem_export_ack ack
          WHERE ack.tenant_id = state.tenant_id AND ack.destination = state.destination
            AND ${acknowledgment} = deleted.id
        )
      ) WHERE state.tenant_id = ${target.tenantId}::uuid AND EXISTS (
        SELECT 1 FROM security_config config WHERE config.tenant_id = state.tenant_id
          AND config.siem_export_enabled ${includeLogs}
          AND state.destination = encode(sha256(convert_to(config.siem_export_webhook_url, 'UTF8')), 'hex')
      )
      RETURNING state.tenant_id
    ) SELECT id FROM deleted
  `
}

async function runLockedBatch(target: RetentionTarget, limit: number): Promise<number | null> {
  return withTelemetrySystemDb(() =>
    db().transaction(async (tx: Tx) => {
      const lock = await tx.execute(
        sql`SELECT pg_try_advisory_xact_lock(${OBSERVABILITY_RETENTION_ADVISORY_LOCK_KEY}::bigint) AS locked`,
      )
      if (!readLockAcquired(lock)) return null
      if (target.table === "integration_observed_client_tool" && target.tenantId) {
        await tx.execute(sql`SELECT set_config('app.tenant_id', ${target.tenantId}, true)`)
      }
      if (target.tenantId && siemAccounted(target.table)) {
        await tx.execute(sql`SELECT tenant_id FROM siem_export_state
        WHERE tenant_id = ${target.tenantId}::uuid ORDER BY destination FOR UPDATE`)
      }
      if (target.table === "audit_trail") {
        await tx.execute(sql`SELECT set_config('audit_trail.allow_delete', 'on', true)`)
      }
      const deleted = await tx.execute(purgeWithSiemAccountingSql(target, limit))
      return Array.isArray(deleted) ? deleted.length : 0
    }),
  )
}

export type BatchRunner = (target: RetentionTarget, limit: number) => Promise<number | null>

export async function purgeTarget(
  target: RetentionTarget,
  runBatch: BatchRunner = runLockedBatch,
): Promise<{ deleted: number; locked: boolean }> {
  let deleted = 0
  for (let batch = 0; batch < OBSERVABILITY_RETENTION_MAX_BATCHES; batch += 1) {
    const count = await runBatch(target, OBSERVABILITY_RETENTION_BATCH_SIZE)
    if (count === null) return { deleted, locked: true }
    deleted += count
    if (count < OBSERVABILITY_RETENTION_BATCH_SIZE) break
  }
  return { deleted, locked: false }
}

export async function sweepTargets(
  targets: readonly RetentionTarget[],
  runBatch: BatchRunner = runLockedBatch,
): Promise<RetentionOutcome> {
  const tallies: PurgeTally[] = []
  for (const target of targets) {
    const result = await purgeTarget(target, runBatch)
    if (result.deleted > 0) tallies.push({ table: target.table, tenantId: target.tenantId, deleted: result.deleted })
    if (result.locked) return { kind: "locked", tallies }
  }
  return { kind: "swept", tallies }
}

export function retentionPurgeAuditRow(tenantId: string, tallies: readonly PurgeTally[], now: Date) {
  const counts = Object.fromEntries(tallies.map((tally) => [tally.table, tally.deleted]))
  return {
    tenantId,
    actorId: SYSTEM_AUDIT_ACTOR_ID,
    actorEmail: RETENTION_ACTOR_EMAIL,
    action: "retention_purge",
    resource: "observability_retention",
    resourceId: tenantId,
    details: systemAuditDetails(SystemAuditSubject.OBSERVABILITY_RETENTION, {
      deleted: counts,
      sweptAt: now.toISOString(),
    }),
    ipAddress: "system",
  }
}

async function auditPurge(tenantId: string, tallies: readonly PurgeTally[], now: Date): Promise<void> {
  await db()
    .insert(auditTrailTable)
    .values(await signAuditRow(retentionPurgeAuditRow(tenantId, tallies, now)))
}

export async function runObservabilityRetention(now: Date = new Date(nowMs())): Promise<RetentionOutcome> {
  const [tenants, rows] = await Promise.all([
    db().select({ id: tenantTable.id }).from(tenantTable).where(eq(tenantTable.isDeploymentTenant, true)),
    loadAllRetentionRows(),
  ])
  const outcome = await sweepTargets(
    planRetentionTargets(
      now,
      tenants.map((tenant) => tenant.id),
      rows,
    ),
  )
  const tenantIds = [...new Set(outcome.tallies.flatMap((tally) => (tally.tenantId ? [tally.tenantId] : [])))]
  for (const tenantId of tenantIds) {
    await auditPurge(
      tenantId,
      outcome.tallies.filter((tally) => tally.tenantId === tenantId),
      now,
    )
  }
  await summariseAuthFailureWindows(now)
  return outcome
}

const state: { intervalId: ReturnType<typeof setInterval> | null; running: boolean } = {
  intervalId: null,
  running: false,
}

async function runSweep(): Promise<void> {
  if (state.running) return
  state.running = true
  try {
    const outcome = await runObservabilityRetention()
    if (outcome.tallies.length > 0) {
      logger.info("observability retention purge completed", {
        outcome: outcome.kind,
        deleted: outcome.tallies.reduce((sum, tally) => sum + tally.deleted, 0),
      })
    }
  } catch (error) {
    logger.error("observability retention purge failed", {
      error: error,
    })
  } finally {
    state.running = false
  }
}

export function startObservabilityRetentionScheduler(): void {
  if (process.env.OBSERVABILITY_RETENTION_ENABLED === "false") return
  if (state.intervalId) return
  void runSweep()
  state.intervalId = setInterval(() => void runSweep(), OBSERVABILITY_RETENTION_INTERVAL_MS)
}

export function stopObservabilityRetentionScheduler(): void {
  if (state.intervalId) clearInterval(state.intervalId)
  state.intervalId = null
}
