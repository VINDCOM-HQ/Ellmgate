import { and, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm"
import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"
import { db } from "#db"
import { auditTrailTable, enrollmentActivationTable } from "#schema"
import { suspectedCloneIds } from "./clone-detection"
import {
  GATEWAY_DEVICE_ACTIONS,
  GATEWAY_DEVICE_REFUSED_ACTION,
  GATEWAY_DEVICE_WOULD_REFUSE_ACTION,
} from "./gateway-device-refusals"
import {
  MEASURES,
  columnName,
  count,
  summariseClients,
  summariseDevices,
  summariseWindows,
  type CategoryRow,
  type ClientRow,
  type DeviceInfo,
  type TopDeviceRow,
  type TotalsRow,
} from "./device-policy-telemetry-summary"
import { heartbeatEvidence } from "./gateway-device-heartbeat"
import { readGatewayPollers } from "#lib/server/enrollment/gateway-pollers.ts"
import { safeToEnforce } from "./safe-to-enforce"
import { loadUserKeyPolicy } from "./user-key-policy"
import { wouldRefuseCounts } from "./would-refuse"

type Window = DevicePolicyTelemetry.Window

const HOUR_MS = 3_600_000
const MODE_CHANGE_ACTION = "tenant_require_enrolled_device_change"
const SQL_WORD = /^[a-z_]+$/
const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"

const a = auditTrailTable

function categoryCase(): SQL<string | null> {
  const branches = Object.entries(GatewayDeviceRefusals.CATEGORY_OF).map(([reason, category]) => {
    if (!SQL_WORD.test(reason) || !SQL_WORD.test(category)) throw new Error("Unexpected refusal category")
    return `WHEN '${reason}' THEN '${category}'`
  })
  return sql<string | null>`(CASE ${a.details}->>'reason' ${sql.raw(branches.join(" "))} END)`
}

const requestCount = sql<number>`(CASE WHEN ${a.details}->>'count' ~ '^[0-9]{1,7}$' THEN (${a.details}->>'count')::int ELSE 1 END)`
const enrollmentId = sql<
  string | null
>`(CASE WHEN ${a.details}->>'enrollmentId' ~ ${sql.raw(`'${UUID_PATTERN}'`)} THEN ${a.details}->>'enrollmentId' END)`

function since(now: Date, window: Window): Date {
  return new Date(now.getTime() - DevicePolicyTelemetry.WINDOW_HOURS[window] * HOUR_MS)
}

function scope(tenantId: string, from: Date): SQL | undefined {
  return and(eq(a.tenantId, tenantId), inArray(a.action, [...GATEWAY_DEVICE_ACTIONS]), gt(a.createdAt, from))
}

function measureColumns(now: Date): Record<string, SQL> {
  return Object.fromEntries(
    DevicePolicyTelemetry.WINDOWS.flatMap((window) => {
      const inWindow = sql`${a.createdAt} > ${since(now, window).toISOString()}::timestamptz`
      const measures: Record<(typeof MEASURES)[number], SQL> = {
        requests: sql`coalesce(sum(${requestCount}) FILTER (WHERE ${inWindow}), 0)::bigint`,
        users: sql`count(DISTINCT ${a.resourceId}) FILTER (WHERE ${inWindow})::int`,
        devices: sql`count(DISTINCT ${enrollmentId}) FILTER (WHERE ${inWindow})::int`,
      }
      return MEASURES.map((measure) => [columnName(window, measure), measures[measure]])
    }),
  )
}

function totalColumns(now: Date): Record<string, SQL> {
  const actionIs = (action: string) => sql`${a.action} = ${action}`
  const extra = DevicePolicyTelemetry.WINDOWS.flatMap((window) => {
    const inWindow = sql`${a.createdAt} > ${since(now, window).toISOString()}::timestamptz`
    return [
      [
        columnName(window, "refused"),
        sql`coalesce(sum(${requestCount}) FILTER (WHERE ${inWindow} AND ${actionIs(GATEWAY_DEVICE_REFUSED_ACTION)}), 0)::bigint`,
      ],
      [
        columnName(window, "wouldRefuse"),
        sql`coalesce(sum(${requestCount}) FILTER (WHERE ${inWindow} AND ${actionIs(GATEWAY_DEVICE_WOULD_REFUSE_ACTION)}), 0)::bigint`,
      ],
      [
        columnName(window, "wouldRefuseUsers"),
        sql`count(DISTINCT ${a.resourceId}) FILTER (WHERE ${inWindow} AND ${actionIs(GATEWAY_DEVICE_WOULD_REFUSE_ACTION)})::int`,
      ],
    ] as const
  })
  return { ...measureColumns(now), ...Object.fromEntries(extra) }
}

async function windowRows(
  tenantId: string,
  now: Date,
): Promise<{ rows: CategoryRow[]; totals: TotalsRow | undefined }> {
  const widest = since(now, "30d")
  const category = categoryCase()
  const [rows, totals] = await Promise.all([
    db()
      .select({ category, ...measureColumns(now) })
      .from(a)
      .where(scope(tenantId, widest))
      .groupBy(category),
    db().select(totalColumns(now)).from(a).where(scope(tenantId, widest)),
  ])
  return { rows, totals: totals[0] }
}

async function deviceRows(tenantId: string, from: Date): Promise<TopDeviceRow[]> {
  const requests = sql<number>`sum(${requestCount})::bigint`
  return db()
    .select({
      enrollmentId: sql<string>`${enrollmentId}`,
      requests,
      users: sql<number>`count(DISTINCT ${a.resourceId})::int`,
      lastSeenAt: sql<Date>`max(${a.createdAt})`,
      categories: sql<string[] | null>`array_agg(DISTINCT ${categoryCase()})`,
    })
    .from(a)
    .where(and(scope(tenantId, from), sql`${enrollmentId} IS NOT NULL`))
    .groupBy(enrollmentId)
    .orderBy(desc(requests), enrollmentId)
    .limit(DevicePolicyTelemetry.FLAG_SCAN_LIMIT)
}

async function clientRows(tenantId: string, from: Date): Promise<ClientRow[]> {
  const issuer = sql<string | null>`${a.details}->>'clientIssuer'`
  const clientId = sql<string | null>`${a.details}->>'clientId'`
  const requests = sql<number>`sum(${requestCount})::bigint`
  return db()
    .select({ issuer, clientId, requests, users: sql<number>`count(DISTINCT ${a.resourceId})::int` })
    .from(a)
    .where(and(scope(tenantId, from), sql`${issuer} IS NOT NULL`, sql`${clientId} IS NOT NULL`))
    .groupBy(issuer, clientId)
    .orderBy(desc(requests), issuer, clientId)
    .limit(DevicePolicyTelemetry.TOP_LIMIT)
}

async function deviceInfo(tenantId: string, ids: readonly string[]): Promise<Map<string, DeviceInfo>> {
  if (ids.length === 0) return new Map()
  const t = enrollmentActivationTable
  const rows = await db()
    .select({ id: t.id, status: t.status, hostname: t.hostname })
    .from(t)
    .where(and(eq(t.tenantId, tenantId), inArray(t.id, [...ids])))
  return new Map(rows.map((row) => [row.id, { status: row.status, hostname: row.hostname }]))
}

export async function reportModeSince(tenantId: string): Promise<Date | null> {
  const [row] = await db()
    .select({ at: a.createdAt })
    .from(a)
    .where(and(eq(a.tenantId, tenantId), eq(a.action, MODE_CHANGE_ACTION), sql`${a.details}->>'afterMode' = 'report'`))
    .orderBy(desc(a.createdAt))
    .limit(1)
  return row?.at ?? null
}

async function topLists(tenantId: string, now: Date, window: Window) {
  const from = since(now, window)
  const [devices, clients] = await Promise.all([deviceRows(tenantId, from), clientRows(tenantId, from)])
  const ids = devices.map((row) => row.enrollmentId)
  const [info, clones] = await Promise.all([deviceInfo(tenantId, ids), suspectedCloneIds(tenantId, ids, now)])
  return { window, ...summariseDevices(devices, info, clones), clients: summariseClients(clients) }
}

export async function devicePolicyTelemetry(
  tenantId: string,
  now: Date,
  topWindow: Window,
): Promise<DevicePolicyTelemetry.Report> {
  const [policy, windows, top, reportSince, consoleWouldRefuse, evidence] = await Promise.all([
    loadUserKeyPolicy(tenantId),
    windowRows(tenantId, now),
    topLists(tenantId, now, topWindow),
    reportModeSince(tenantId),
    wouldRefuseCounts(tenantId, now, DevicePolicyTelemetry.MINIMUM_REPORT_DAYS),
    readGatewayPollers(now.getTime()).then((pollers) => heartbeatEvidence(tenantId, now, pollers)),
  ])
  const totals = windows.totals
  return {
    generatedAt: now.toISOString(),
    mode: policy.requireEnrolledDeviceMode,
    windows: summariseWindows(windows.rows, totals),
    top: { window: top.window, devices: top.devices, clients: top.clients, flags: top.flags },
    safeToEnforce: safeToEnforce({
      mode: policy.requireEnrolledDeviceMode,
      now,
      reportSince,
      gatewayWouldRefuseUsers: count(totals?.[columnName("7d", "wouldRefuseUsers")]),
      gatewayWouldRefuseRequests: count(totals?.[columnName("7d", "wouldRefuse")]),
      consoleWouldRefuseUsers: consoleWouldRefuse.users,
      evidence,
    }),
  }
}
