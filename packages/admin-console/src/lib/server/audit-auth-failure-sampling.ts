import { sql } from "drizzle-orm"
import { SYSTEM_AUDIT_ACTOR_ID, SystemAuditSubject } from "@vindcom/admin-console-core/system-audit-actor"
import { db } from "#db"
import { auditAuthFailureWindowTable, auditTrailTable } from "#schema"

export const AUTH_FAILURE_WINDOW_MS = 5 * 60_000
export const AUTH_FAILURE_SAMPLE_PER_SOURCE = 5
export const AUTH_FAILURE_SAMPLE_PER_TENANT = 100
export const AUTH_FAILURE_WINDOW_KEEP_MS = 24 * 60 * 60_000
export const AUTH_FAILURE_SUMMARY_BATCH = 500
export const AUTH_FAILURE_AGGREGATE_ACTION = "auth_failure_aggregate"

const ALL_SOURCES = "*"
const MAX_PATH_CHARS = 512
const MAX_IP_CHARS = 45
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OPAQUE_SEGMENT = /^(?=.*\d)[A-Za-z0-9_-]{16,}$|^\d+$/

export type SampleDecision = { readonly record: boolean; readonly attempts: number }

export function authFailureWindowStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / AUTH_FAILURE_WINDOW_MS) * AUTH_FAILURE_WINDOW_MS)
}

export function normaliseAuthFailurePath(pathname: string): string {
  const template = pathname
    .split("/")
    .map((segment) => (UUID_SEGMENT.test(segment) || OPAQUE_SEGMENT.test(segment) ? ":id" : segment))
    .join("/")
  return template.slice(0, MAX_PATH_CHARS) || "/"
}

export function normaliseAuthFailureIp(ip: string): string {
  const trimmed = ip.trim().slice(0, MAX_IP_CHARS)
  return trimmed.length > 0 && trimmed !== ALL_SOURCES ? trimmed : "unknown"
}

export function shouldRecordSample(sourceAttempts: number, tenantAttempts: number): boolean {
  return sourceAttempts <= AUTH_FAILURE_SAMPLE_PER_SOURCE && tenantAttempts <= AUTH_FAILURE_SAMPLE_PER_TENANT
}

function firstNumber(rows: unknown, column: string): number {
  if (!Array.isArray(rows) || rows.length === 0) return 0
  const first: unknown = rows[0]
  if (!first || typeof first !== "object") return 0
  return Number((first as Record<string, unknown>)[column] ?? 0)
}

function bumpWindowSql(tenantId: string, ip: string, path: string, windowStart: Date, now: Date) {
  const w = auditAuthFailureWindowTable
  return sql`
    INSERT INTO ${w} (tenant_id, ip_address, path, window_start, attempts, suppressed, first_seen, last_seen)
    VALUES (${tenantId}, ${ip}, ${path}, ${windowStart.toISOString()}::timestamptz, 1, 0,
            ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)
    ON CONFLICT (tenant_id, ip_address, path, window_start)
    DO UPDATE SET attempts = ${w.attempts} + 1, last_seen = EXCLUDED.last_seen
    RETURNING ${w.attempts} AS attempts
  `
}

export async function recordUnauthenticatedFailure(input: {
  tenantId: string
  ip: string
  pathname: string
  now?: Date
}): Promise<SampleDecision> {
  const now = input.now ?? new Date()
  const windowStart = authFailureWindowStart(now)
  const ip = normaliseAuthFailureIp(input.ip)
  const path = normaliseAuthFailurePath(input.pathname)
  const tenantAttempts = firstNumber(
    await db().execute(bumpWindowSql(input.tenantId, ALL_SOURCES, ALL_SOURCES, windowStart, now)),
    "attempts",
  )
  const sourceAttempts = firstNumber(
    await db().execute(bumpWindowSql(input.tenantId, ip, path, windowStart, now)),
    "attempts",
  )
  const record = shouldRecordSample(sourceAttempts, tenantAttempts)
  if (!record) {
    const w = auditAuthFailureWindowTable
    await db().execute(sql`
      UPDATE ${w} SET suppressed = ${w.suppressed} + 1
      WHERE ${w.tenantId} = ${input.tenantId} AND ${w.ipAddress} = ${ip}
        AND ${w.path} = ${path} AND ${w.windowStart} = ${windowStart.toISOString()}::timestamptz
    `)
  }
  return { record, attempts: sourceAttempts }
}

export function summariseWindowsSql(now: Date, limit: number = AUTH_FAILURE_SUMMARY_BATCH) {
  const w = auditAuthFailureWindowTable
  const a = auditTrailTable
  const closedBefore = new Date(now.getTime() - AUTH_FAILURE_WINDOW_MS).toISOString()
  return sql`
    WITH due AS (
      UPDATE ${w} SET summarised_at = ${now.toISOString()}::timestamptz
      WHERE (tenant_id, ip_address, path, window_start) IN (
        SELECT tenant_id, ip_address, path, window_start FROM ${w}
        WHERE summarised_at IS NULL AND window_start < ${closedBefore}::timestamptz
        ORDER BY window_start
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING tenant_id, ip_address, path, window_start, attempts, suppressed
    ),
    written AS (
      INSERT INTO ${a} (tenant_id, actor_id, action, resource, details, ip_address)
      SELECT due.tenant_id, ${SYSTEM_AUDIT_ACTOR_ID}::uuid, ${AUTH_FAILURE_AGGREGATE_ACTION}, 'api_access',
        jsonb_build_object(
          'subject', ${SystemAuditSubject.AUTH_FAILURE_SAMPLING}::text,
          'path', due.path,
          'status', 401,
          'outcome', 'denied',
          'windowStart', due.window_start,
          'windowEnd', due.window_start + make_interval(secs => ${AUTH_FAILURE_WINDOW_MS / 1000}),
          'attempts', due.attempts,
          'sampled', due.attempts - due.suppressed,
          'suppressed', due.suppressed
        ),
        due.ip_address
      FROM due
      WHERE due.suppressed > 0 AND due.ip_address <> ${ALL_SOURCES}
      RETURNING 1
    )
    SELECT (SELECT COUNT(*) FROM due)::int AS closed, (SELECT COUNT(*) FROM written)::int AS summarised
  `
}

export function pruneWindowsSql(now: Date) {
  const w = auditAuthFailureWindowTable
  const before = new Date(now.getTime() - AUTH_FAILURE_WINDOW_KEEP_MS).toISOString()
  return sql`
    DELETE FROM ${w} WHERE summarised_at IS NOT NULL AND window_start < ${before}::timestamptz
  `
}

export async function summariseAuthFailureWindows(now: Date = new Date()): Promise<number> {
  const rows = await db().execute(summariseWindowsSql(now))
  await db().execute(pruneWindowsSql(now))
  return firstNumber(rows, "summarised")
}
