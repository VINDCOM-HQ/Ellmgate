import { and, desc, eq, sql, type SQL } from "drizzle-orm"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { db } from "#db"
import { invalidCursor } from "#lib/server/paginate.ts"
import { enrollmentActivationTable, enrollmentTokenTable } from "#schema"
import { userKeyCountsByActivation } from "./user-key-admin"
import { attestationStateSql } from "./adoption-state"
import { suspectedCloneIds } from "./clone-detection"
import { notBotReplica } from "./fleet-scope"
import {
  activationFilterKey,
  decodeActivationCursor,
  encodeActivationCursor,
  type ActivationCursorPosition,
} from "./page-cursor"
import { loadUserKeyPolicy } from "./user-key-policy"

type ActivationRow = {
  id: string
  tokenId: string
  tokenLabel: string | null
  status: EnrollmentToken.ActivationStatus
  deviceKeyThumbprint: string
  hostname: string | null
  platform: string | null
  arch: string | null
  agentVersion: string | null
  createdAt: Date
  lastHeartbeatAt: Date | null
  revokedAt: Date | null
  unenrolledAt: Date | null
  makProtection: EnrollmentToken.MakProtection | null
  makRegisteredAt: Date | null
  scope: EnrollmentToken.ActivationScope | null
  userKeyCap: number | null
}

export type UserKeyTally = { readonly count: number; readonly capDefault: number; readonly possibleClone: boolean }

export function toActivation(row: ActivationRow, tally: UserKeyTally): EnrollmentToken.Activation {
  return {
    id: row.id,
    tokenId: row.tokenId,
    tokenLabel: row.tokenLabel,
    status: row.status,
    deviceKeyThumbprint: row.deviceKeyThumbprint,
    reportedHostname: row.hostname,
    reportedPlatform: row.platform,
    reportedArch: row.arch,
    reportedAgentVersion: row.agentVersion,
    createdAt: row.createdAt.toISOString(),
    lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    unenrolledAt: row.unenrolledAt?.toISOString() ?? null,
    makProtection: row.makProtection,
    makRegisteredAt: row.makRegisteredAt?.toISOString() ?? null,
    scope: row.scope,
    userKeyCount: tally.count,
    userKeyCap: row.userKeyCap ?? tally.capDefault,
    userKeyCapOverride: row.userKeyCap,
    possibleClone: tally.possibleClone,
  }
}

const columns = {
  id: enrollmentActivationTable.id,
  tokenId: enrollmentActivationTable.tokenId,
  tokenLabel: enrollmentTokenTable.label,
  status: enrollmentActivationTable.status,
  deviceKeyThumbprint: enrollmentActivationTable.deviceKeyThumbprint,
  hostname: enrollmentActivationTable.hostname,
  platform: enrollmentActivationTable.platform,
  arch: enrollmentActivationTable.arch,
  agentVersion: enrollmentActivationTable.agentVersion,
  createdAt: enrollmentActivationTable.createdAt,
  lastHeartbeatAt: enrollmentActivationTable.lastHeartbeatAt,
  revokedAt: enrollmentActivationTable.revokedAt,
  unenrolledAt: enrollmentActivationTable.unenrolledAt,
  makProtection: enrollmentActivationTable.makProtection,
  makRegisteredAt: enrollmentActivationTable.makRegisteredAt,
  scope: enrollmentActivationTable.scope,
  userKeyCap: enrollmentActivationTable.userKeyCap,
}

async function withTallies(tenantId: string, rows: readonly ActivationRow[]): Promise<EnrollmentToken.Activation[]> {
  if (rows.length === 0) return []
  const ids = rows.map((row) => row.id)
  const [counts, policy, clones] = await Promise.all([
    userKeyCountsByActivation(tenantId, ids),
    loadUserKeyPolicy(tenantId),
    suspectedCloneIds(tenantId, ids),
  ])
  return rows.map((row) =>
    toActivation(row, {
      count: counts.get(row.id) ?? 0,
      capDefault: policy.userKeyCapDefault,
      possibleClone: clones.has(row.id),
    }),
  )
}

export type ActivationPage = {
  readonly items: EnrollmentToken.Activation[]
  readonly nextCursor: string | null
}

const positionSql = sql<string>`to_char(${enrollmentActivationTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function afterPosition(position: ActivationCursorPosition | null): SQL | undefined {
  if (!position) return undefined
  return sql`(${enrollmentActivationTable.createdAt}, ${enrollmentActivationTable.id}) < (${position.t}::timestamptz, ${position.id}::uuid)`
}

export async function listActivationPage(
  tenantId: string,
  query: EnrollmentToken.ActivationQuery,
): Promise<ActivationPage> {
  const filterKey = activationFilterKey(query)
  const after = query.cursor ? decodeActivationCursor(query.cursor, filterKey) : null
  if (query.cursor && !after) throw invalidCursor()
  const filters: Array<SQL | undefined> = [
    eq(enrollmentActivationTable.tenantId, tenantId),
    notBotReplica(),
    query.tokenId ? eq(enrollmentActivationTable.tokenId, query.tokenId) : undefined,
    query.status ? eq(enrollmentActivationTable.status, query.status) : undefined,
    query.attestation ? sql`${attestationStateSql()} = ${query.attestation}` : undefined,
    afterPosition(after),
  ]
  const rows = await db()
    .select({ ...columns, position: positionSql })
    .from(enrollmentActivationTable)
    .leftJoin(enrollmentTokenTable, eq(enrollmentTokenTable.id, enrollmentActivationTable.tokenId))
    .where(and(...filters))
    .orderBy(desc(enrollmentActivationTable.createdAt), desc(enrollmentActivationTable.id))
    .limit(query.limit + 1)
  const page = rows.slice(0, query.limit)
  const last = page.at(-1)
  const nextCursor =
    rows.length > query.limit && last ? encodeActivationCursor(filterKey, { t: last.position, id: last.id }) : null
  return { items: await withTallies(tenantId, page), nextCursor }
}

export async function listActivations(
  tenantId: string,
  query: EnrollmentToken.ActivationQuery,
): Promise<EnrollmentToken.Activation[]> {
  return (await listActivationPage(tenantId, query)).items
}

export async function findTenantActivation(
  tenantId: string,
  activationId: string,
): Promise<EnrollmentToken.Activation | null> {
  const [row] = await db()
    .select(columns)
    .from(enrollmentActivationTable)
    .leftJoin(enrollmentTokenTable, eq(enrollmentTokenTable.id, enrollmentActivationTable.tokenId))
    .where(
      and(
        eq(enrollmentActivationTable.tenantId, tenantId),
        eq(enrollmentActivationTable.id, activationId),
        notBotReplica(),
      ),
    )
    .limit(1)
  if (!row) return null
  const [activation] = await withTallies(tenantId, [row])
  return activation ?? null
}
