import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, inArray } from "drizzle-orm"
import { GatewayDeviceRefusals } from "@vindcom/platform-core/schemas/gateway-device-refusals"
import { db } from "#db"
import { auditTrailTable, enrollmentUserKeyTable, userTable } from "#schema"
import { auditRow, systemActor, type UserKeyAuditAction } from "./user-key-audit"
import { signAuditRows } from "#lib/server/audit-signing.ts"

export const GATEWAY_DEVICE_REFUSED_ACTION = "gateway_device_refused"
export const GATEWAY_DEVICE_WOULD_REFUSE_ACTION = "gateway_device_would_refuse"
export const GATEWAY_DEVICE_ACTIONS = [GATEWAY_DEVICE_REFUSED_ACTION, GATEWAY_DEVICE_WOULD_REFUSE_ACTION] as const

function actionFor(outcome: GatewayDeviceRefusals.Outcome): UserKeyAuditAction {
  return outcome === "would_refuse" ? GATEWAY_DEVICE_WOULD_REFUSE_ACTION : GATEWAY_DEVICE_REFUSED_ACTION
}

export function gatewayRefusalDetails(event: GatewayDeviceRefusals.Event): Record<string, unknown> {
  const outcome = event.outcome
  return {
    source: "gateway",
    reason: event.reason,
    category: GatewayDeviceRefusals.CATEGORY_OF[event.reason],
    outcome,
    enrollmentId: event.enrollmentId,
    userKeyId: event.userKeyId,
    occurredAt: event.occurredAt,
    count: event.count,
    ...(event.lastOccurredAt ? { lastOccurredAt: event.lastOccurredAt } : {}),
    ...(event.client ? { clientIssuer: event.client.issuer, clientId: event.client.clientId } : {}),
  }
}

const INGEST_SKEW_MS = 86_400_000

function withinSkew(instant: string | undefined, now: Date): boolean {
  if (instant === undefined) return true
  const at = Date.parse(instant)
  return Number.isFinite(at) && Math.abs(at - now.getTime()) <= INGEST_SKEW_MS
}

export function withinIngestBounds(event: GatewayDeviceRefusals.Event, now: Date): boolean {
  return withinSkew(event.occurredAt, now) && withinSkew(event.lastOccurredAt, now)
}

const linkKey = (userId: string, enrollmentId: string, userKeyId: string): string =>
  `${userId}|${enrollmentId}|${userKeyId}`

async function ownedLinks(tenantId: string, events: readonly GatewayDeviceRefusals.Event[]): Promise<Set<string>> {
  const keyIds = [...new Set(events.flatMap((event) => (event.userKeyId ? [event.userKeyId] : [])))]
  if (keyIds.length === 0) return new Set()
  const k = enrollmentUserKeyTable
  const rows = await db()
    .select({ id: k.id, activationId: k.activationId, userId: k.userId })
    .from(k)
    .where(and(eq(k.tenantId, tenantId), inArray(k.id, keyIds)))
  return new Set(rows.flatMap((row) => (row.userId ? [linkKey(row.userId, row.activationId, row.id)] : [])))
}

function attributed(event: GatewayDeviceRefusals.Event, owned: ReadonlySet<string>): GatewayDeviceRefusals.Event {
  const linked =
    event.enrollmentId !== null &&
    event.userKeyId !== null &&
    owned.has(linkKey(event.userId, event.enrollmentId, event.userKeyId))
  return linked ? event : { ...event, enrollmentId: null, userKeyId: null }
}

export async function recordGatewayDeviceRefusals(
  tenantId: string,
  events: readonly GatewayDeviceRefusals.Event[],
  now: Date = new Date(nowMs()),
): Promise<number> {
  const bounded = events.filter((event) => withinIngestBounds(event, now))
  if (bounded.length === 0) return 0
  const userIds = [...new Set(bounded.map((event) => event.userId))]
  const [known, owned] = await Promise.all([
    db()
      .select({ id: userTable.id })
      .from(userTable)
      .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, userIds))),
    ownedLinks(tenantId, bounded),
  ])
  const inDeployment = new Set(known.map((row) => row.id))
  const rows = bounded
    .filter((event) => inDeployment.has(event.userId))
    .map((event) => attributed(event, owned))
    .map((event) =>
      auditRow({
        tenantId,
        actor: systemActor(null),
        action: actionFor(event.outcome),
        resource: "user",
        resourceId: event.userId,
        details: gatewayRefusalDetails(event),
      }),
    )
  if (rows.length > 0)
    await db()
      .insert(auditTrailTable)
      .values(await signAuditRows(rows))
  return rows.length
}
