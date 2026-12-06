import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, eq, gt, lt, sql, type SQL } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import { GatewayDeviceHeartbeat } from "@vindcom/platform-core/schemas/gateway-device-heartbeat"
import { db } from "#db"
import { auditTrailTable, gatewayDeviceHeartbeatTable } from "#schema"
import type { GatewayPoller } from "./gateway-pollers"
import type { HeartbeatEvidence } from "./safe-to-enforce"
import { auditRow, systemActor } from "./user-key-audit"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const DAY_MS = 86_400_000
export const HEARTBEAT_RETENTION_DAYS = 35
export const HEARTBEAT_INSTANCE_CAP = 200
export const HEARTBEAT_FRESH_MS = 25 * 60_000
export const HEARTBEAT_WINDOWS_PER_INSTANCE_HOUR = 12

const h = gatewayDeviceHeartbeatTable

const kept = (column: PgColumn) =>
  sql`${sql.identifier(column.name)} = GREATEST(${column}, excluded.${sql.identifier(column.name)})`

export type HeartbeatOutcome = "accepted" | "instance_limit" | "window_limit"

type Tx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]

async function hasRow(tx: Tx, query: SQL): Promise<boolean> {
  const rows = await tx.execute(query)
  return Array.isArray(rows) && rows.length > 0
}

async function countOf(tx: Tx, query: SQL): Promise<number> {
  const rows = await tx.execute(query)
  const first: unknown = Array.isArray(rows) ? rows[0] : undefined
  const value = first && typeof first === "object" && "n" in first ? Number(first.n) : 0
  return Number.isFinite(value) ? value : 0
}

async function admission(
  tx: Tx,
  tenantId: string,
  heartbeat: GatewayDeviceHeartbeat.Heartbeat,
): Promise<HeartbeatOutcome> {
  const sameWindow = await hasRow(
    tx,
    sql`SELECT 1 FROM ${h} WHERE ${h.tenantId} = ${tenantId} AND ${h.instanceId} = ${heartbeat.instanceId}
      AND ${h.windowStart} = ${heartbeat.windowStart}::timestamptz`,
  )
  if (sameWindow) return "accepted"
  const knownInstance = await hasRow(
    tx,
    sql`SELECT 1 FROM ${h} WHERE ${h.tenantId} = ${tenantId} AND ${h.instanceId} = ${heartbeat.instanceId}
      AND ${h.lastSeenAt} > ${sqlNow()} - interval '1 hour'`,
  )
  if (!knownInstance) {
    const instances = await countOf(
      tx,
      sql`SELECT count(DISTINCT ${h.instanceId})::int AS n FROM ${h}
        WHERE ${h.tenantId} = ${tenantId} AND ${h.lastSeenAt} > ${sqlNow()} - interval '1 hour'`,
    )
    if (instances >= HEARTBEAT_INSTANCE_CAP) return "instance_limit"
  }
  const windows = await countOf(
    tx,
    sql`SELECT count(*)::int AS n FROM ${h} WHERE ${h.tenantId} = ${tenantId}
      AND ${h.instanceId} = ${heartbeat.instanceId} AND ${h.firstSeenAt} > ${sqlNow()} - interval '1 hour'`,
  )
  return windows >= HEARTBEAT_WINDOWS_PER_INSTANCE_HOUR ? "window_limit" : "accepted"
}

export async function recordGatewayHeartbeat(
  tenantId: string,
  heartbeat: GatewayDeviceHeartbeat.Heartbeat,
): Promise<HeartbeatOutcome> {
  return db().transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${"gateway_device_heartbeat_cap:" + tenantId}, 0))`,
    )
    const outcome = await admission(tx, tenantId, heartbeat)
    if (outcome !== "accepted") return outcome
    await tx.execute(sql`
      INSERT INTO ${h} (
        "tenant_id", "instance_id", "window_start", "window_end", "gateway_version", "min_reporting_version",
        "heartbeats", "evaluated_enforce", "evaluated_report", "refused", "would_refuse", "dropped_queue_full",
        "dropped_window_cap", "dropped_delivery_failed", "dropped_requests"
      ) VALUES (
        ${tenantId}, ${heartbeat.instanceId}, ${heartbeat.windowStart}::timestamptz,
        ${heartbeat.windowEnd}::timestamptz, ${heartbeat.gatewayVersion}, ${heartbeat.reportingVersion}, 1,
        ${heartbeat.evaluated.enforce}, ${heartbeat.evaluated.report}, ${heartbeat.refused}, ${heartbeat.wouldRefuse},
        ${heartbeat.dropped.queueFull}, ${heartbeat.dropped.windowCap}, ${heartbeat.dropped.deliveryFailed},
        ${heartbeat.droppedRequests}
      )
      ON CONFLICT ("tenant_id", "instance_id", "window_start") DO UPDATE SET
        "gateway_version" = excluded."gateway_version",
        "min_reporting_version" = LEAST(${h.minReportingVersion}, excluded."min_reporting_version"),
        "heartbeats" = ${h.heartbeats} + 1,
        ${kept(h.windowEnd)},
        ${kept(h.evaluatedEnforce)},
        ${kept(h.evaluatedReport)},
        ${kept(h.refused)},
        ${kept(h.wouldRefuse)},
        ${kept(h.droppedQueueFull)},
        ${kept(h.droppedWindowCap)},
        ${kept(h.droppedDeliveryFailed)},
        ${kept(h.droppedRequests)},
        "last_seen_at" = ${sqlNow()}
    `)
    return "accepted"
  })
}

const CAP_AUDIT_INTERVAL_MS = 3_600_000
const capAudited = new Map<string, number>()

export async function auditHeartbeatInstanceCap(
  tenantId: string,
  instanceId: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const last = capAudited.get(tenantId)
  if (last !== undefined && nowMs - last < CAP_AUDIT_INTERVAL_MS) return
  capAudited.set(tenantId, nowMs)
  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow(
        auditRow({
          tenantId,
          actor: systemActor(null),
          action: "gateway_device_heartbeat_instance_limit",
          resource: "tenant",
          resourceId: tenantId,
          details: { instanceId, cap: HEARTBEAT_INSTANCE_CAP },
        }),
      ),
    )
}

export async function purgeStaleGatewayHeartbeatsBatch(limit: number): Promise<number> {
  const result = await db().execute(sql`
    DELETE FROM ${h}
    WHERE (${h.tenantId}, ${h.instanceId}, ${h.windowStart}) IN (
      SELECT ${h.tenantId}, ${h.instanceId}, ${h.windowStart} FROM ${h}
      WHERE ${h.lastSeenAt} < ${sqlNow()} - make_interval(days => ${HEARTBEAT_RETENTION_DAYS})
      ORDER BY ${h.lastSeenAt}
      LIMIT ${limit}
    )
    RETURNING ${h.instanceId}
  `)
  return Array.isArray(result) ? result.length : 0
}

const total = (column: PgColumn) => sql<string | number | null>`coalesce(sum(${column}), 0)::bigint`

function count(value: string | number | null | undefined): number {
  const parsed = Number(value ?? 0)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
}

async function recentlyHeartbeating(tenantId: string, now: Date): Promise<ReadonlySet<string>> {
  const rows = await db()
    .selectDistinct({ instanceId: h.instanceId })
    .from(h)
    .where(and(eq(h.tenantId, tenantId), gt(h.lastSeenAt, new Date(now.getTime() - HEARTBEAT_FRESH_MS))))
  return new Set(rows.map((row) => row.instanceId))
}

function silentCount(pollers: readonly GatewayPoller[], heartbeating: ReadonlySet<string>): number {
  return pollers.filter(
    (poller) =>
      !poller.capabilities.includes(GatewayDeviceHeartbeat.HEARTBEAT_CAPABILITY) || !heartbeating.has(poller.replica),
  ).length
}

export async function heartbeatEvidence(
  tenantId: string,
  now: Date,
  pollers: readonly GatewayPoller[] | null,
): Promise<HeartbeatEvidence> {
  const from = new Date(now.getTime() - DevicePolicyTelemetry.MINIMUM_REPORT_DAYS * DAY_MS)
  const inventory = pollers !== null && pollers.length > 0 ? pollers : null
  const [[row], heartbeating] = await Promise.all([
    db()
      .select({
        heartbeats: sql<number>`count(*)::int`,
        gatewayInstances: sql<number>`count(DISTINCT ${h.instanceId})::int`,
        evaluatedRequests: total(h.evaluatedReport),
        droppedQueueFull: total(h.droppedQueueFull),
        droppedWindowCap: total(h.droppedWindowCap),
        droppedDeliveryFailed: total(h.droppedDeliveryFailed),
        droppedRequests: total(h.droppedRequests),
        outdatedGateways: sql<number>`count(DISTINCT ${h.instanceId}) FILTER (WHERE ${h.minReportingVersion} < ${GatewayDeviceHeartbeat.REPORTING_VERSION})::int`,
        lastHeartbeatAt: sql<Date | string | null>`max(${h.lastSeenAt})`,
      })
      .from(h)
      .where(and(eq(h.tenantId, tenantId), gt(h.windowEnd, from), lt(h.windowStart, now))),
    recentlyHeartbeating(tenantId, now),
  ])
  const last = row?.lastHeartbeatAt ? new Date(row.lastHeartbeatAt) : null
  return {
    heartbeats: count(row?.heartbeats),
    gatewayInstances: count(row?.gatewayInstances),
    evaluatedRequests: count(row?.evaluatedRequests),
    droppedRecords: count(row?.droppedQueueFull) + count(row?.droppedWindowCap) + count(row?.droppedDeliveryFailed),
    droppedRequests: count(row?.droppedRequests),
    outdatedGateways: count(row?.outdatedGateways),
    silentGateways: inventory ? silentCount(inventory, heartbeating) : 0,
    gatewayInventoryAvailable: inventory !== null,
    lastHeartbeatAt: last && !Number.isNaN(last.getTime()) ? last : null,
  }
}
