import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import type { DeviceAuditScope } from "./agent-audit-binding"
import type { SequenceHistory, StoredSequence } from "./agent-audit-sequences"

const AGENT_PEP = "agent_pep"

function deviceRows(tenantId: string, deviceId: string) {
  return and(
    eq(auditTrailTable.tenantId, tenantId),
    eq(auditTrailTable.resource, AGENT_PEP),
    sql`${auditTrailTable.details} ->> 'deviceId' = ${deviceId}`,
  )
}

export async function deviceBoundCaller(tenantId: string, deviceId: string): Promise<string | null> {
  const caller = sql<string | null>`${auditTrailTable.details} ->> 'caller'`
  const [first] = await db()
    .select({ caller })
    .from(auditTrailTable)
    .where(and(deviceRows(tenantId, deviceId), isNotNull(caller)))
    .orderBy(asc(auditTrailTable.createdAt), asc(auditTrailTable.id))
    .limit(1)
  return first?.caller ?? null
}

export async function sequenceHistory(
  tenantId: string,
  deviceId: string,
  scope: DeviceAuditScope,
  sequences: readonly number[],
): Promise<SequenceHistory> {
  const details = auditTrailTable.details
  const sequence = sql<number>`(${details} ->> 'sequence')::bigint`
  const device = and(
    deviceRows(tenantId, deviceId),
    sql`${details} ->> 'caller' = ${scope.caller}`,
    sql`${details} ->> 'enrollment' = ${scope.enrollment}`,
  )
  const [latest] = await db()
    .select({ previousMax: sql<string | null>`max(${sequence})` })
    .from(auditTrailTable)
    .where(device)
  const stored =
    sequences.length === 0
      ? []
      : await db()
          .select({
            sequence: sql<string>`${sequence}`,
            eventId: sql<string>`${details} ->> 'eventId'`,
            occurredAt: sql<string>`${details} ->> 'occurredAt'`,
            hash: sql<string | null>`${details} -> 'deviceRecord' ->> 'hash'`,
          })
          .from(auditTrailTable)
          .where(and(device, inArray(sequence, [...sequences])))
  const previous = latest?.previousMax
  return {
    previousMax: previous === null || previous === undefined ? null : Number(previous),
    stored: stored.map(
      (row): StoredSequence => ({
        sequence: Number(row.sequence),
        eventId: Number(row.eventId),
        occurredAt: String(row.occurredAt),
        hash: row.hash ?? null,
      }),
    ),
  }
}
