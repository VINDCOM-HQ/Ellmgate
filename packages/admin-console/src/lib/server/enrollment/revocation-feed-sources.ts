import { and, asc, desc, eq, inArray, isNotNull, ne, sql, type SQL, type SQLWrapper } from "drizzle-orm"
import type { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { CredentialVersion } from "@vindcom/platform-core/auth/credential-version"
import { db } from "#db"
import {
  agentRegistrationTable,
  botRevocationEventTable,
  enrollmentActivationTable,
  enrollmentUserKeyTable,
  userCredentialEventTable,
} from "#schema"
import { botFeedEntry, botFeedRows, feedInstant } from "#lib/server/enrollment/revocation-events.ts"
import { FeedKind, type FeedStream, type StreamPosition } from "#lib/server/enrollment/revocation-feed-cursor.ts"

export const FEED_OVERLAP_SECONDS = 120

const MAX_DEVICE_IDS = 64

export type Positioned = {
  readonly t: Date
  readonly kind: FeedKind
  readonly id: string
  readonly settled: boolean
  readonly entry: UserKeyDocuments.RevocationEntryV2
}

export type Lower = { readonly after: StreamPosition } | { readonly from: string } | null

export type SourceRange = { readonly lower: Lower; readonly upTo: StreamPosition | null }

export type Direction = "oldest" | "newest"

export type SourceRead = {
  readonly tenantId: string
  readonly range: SourceRange
  readonly limit: number
  readonly direction: Direction
  readonly consoleSettledBeforeMs: number
}

type Key = { readonly instant: SQL; readonly kind: SQL | null; readonly id: SQLWrapper }

function at(position: StreamPosition): SQL {
  return sql`${new Date(position.t).toISOString()}::timestamptz`
}

function after(key: Key, position: StreamPosition): SQL {
  const tail = key.kind
    ? sql`(${key.kind} > ${position.k} OR (${key.kind} = ${position.k} AND ${key.id} > ${position.id}::uuid))`
    : sql`${key.id} > ${position.id}::uuid`
  return sql`(${key.instant} > ${at(position)} OR (${key.instant} = ${at(position)} AND ${tail}))`
}

function atOrBefore(key: Key, position: StreamPosition): SQL {
  const tail = key.kind
    ? sql`(${key.kind} < ${position.k} OR (${key.kind} = ${position.k} AND ${key.id} <= ${position.id}::uuid))`
    : sql`${key.id} <= ${position.id}::uuid`
  return sql`(${key.instant} < ${at(position)} OR (${key.instant} = ${at(position)} AND ${tail}))`
}

function lowerBound(key: Key, lower: Lower): SQL | undefined {
  if (lower === null) return undefined
  if ("from" in lower) return sql`${key.instant} >= ${lower.from}::timestamptz`
  return after(key, lower.after)
}

function inRange(key: Key, range: SourceRange): SQL | undefined {
  return and(lowerBound(key, range.lower), range.upTo ? atOrBefore(key, range.upTo) : undefined)
}

function ordered(key: Key, direction: Direction): SQL[] {
  const columns = key.kind ? [key.instant, key.kind, key.id] : [key.instant, key.id]
  return columns.map((column) => (direction === "oldest" ? asc(column) : desc(column)))
}

function settledByConsoleClock(t: Date, read: SourceRead): boolean {
  return t.getTime() <= read.consoleSettledBeforeMs
}

async function botEntries(read: SourceRead): Promise<Positioned[]> {
  const t = botRevocationEventTable
  const key: Key = { instant: feedInstant(t.occurredAt), kind: sql`${t.kind} COLLATE "C"`, id: t.id }
  const rows = await botFeedRows({
    tenantId: read.tenantId,
    range: inRange(key, read.range),
    limit: read.limit,
    direction: read.direction,
  })
  return rows.flatMap((row) => {
    const entry = botFeedEntry(row)
    const kind = FeedKind.safeParse(row.kind)
    return entry && kind.success
      ? [
          {
            t: row.occurredAt,
            kind: kind.data,
            id: row.id,
            settled: settledByConsoleClock(row.occurredAt, read),
            entry,
          },
        ]
      : []
  })
}

async function enrollmentEntries(read: SourceRead): Promise<Positioned[]> {
  const a = enrollmentActivationTable
  const closedAt = feedInstant(sql`COALESCE(${a.revokedAt}, ${a.unenrolledAt})`)
  const key: Key = { instant: closedAt, kind: null, id: a.id }
  const rows = await db()
    .select({
      id: a.id,
      thumbprint: a.deviceKeyThumbprint,
      makThumbprint: a.makThumbprint,
      closedAt: sql<Date>`${closedAt}`.mapWith((value: string | Date) => new Date(value)),
    })
    .from(a)
    .where(
      and(
        eq(a.tenantId, read.tenantId),
        ne(a.status, "active"),
        sql`${closedAt} IS NOT NULL`,
        inRange(key, read.range),
      ),
    )
    .orderBy(...ordered(key, read.direction))
    .limit(read.limit)
  if (rows.length === 0) return []
  const devices = await db()
    .select({ activationId: agentRegistrationTable.enrollmentActivationId, deviceId: agentRegistrationTable.deviceId })
    .from(agentRegistrationTable)
    .where(
      and(
        eq(agentRegistrationTable.tenantId, read.tenantId),
        inArray(
          agentRegistrationTable.enrollmentActivationId,
          rows.map((row) => row.id),
        ),
        isNotNull(agentRegistrationTable.deviceId),
      ),
    )
  return rows.map((row) => ({
    t: row.closedAt,
    kind: "enrollment" as const,
    id: row.id,
    settled: settledByConsoleClock(row.closedAt, read),
    entry: {
      kind: "enrollment" as const,
      enrollmentId: row.id,
      deviceKeyThumbprint: String(row.thumbprint),
      makThumbprint: row.makThumbprint,
      deviceIds: devices
        .filter((device) => device.activationId === row.id && device.deviceId)
        .map((device) => String(device.deviceId))
        .slice(0, MAX_DEVICE_IDS),
      revokedAt: row.closedAt.toISOString(),
    },
  }))
}

async function userKeyEntries(read: SourceRead): Promise<Positioned[]> {
  const t = enrollmentUserKeyTable
  const key: Key = { instant: feedInstant(t.closedAt), kind: null, id: t.id }
  const rows = await db()
    .select({ id: t.id, activationId: t.activationId, thumbprint: t.keyThumbprint, closedAt: t.closedAt })
    .from(t)
    .where(and(eq(t.tenantId, read.tenantId), ne(t.status, "active"), isNotNull(t.closedAt), inRange(key, read.range)))
    .orderBy(...ordered(key, read.direction))
    .limit(read.limit)
  return rows.flatMap((row) =>
    row.closedAt
      ? [
          {
            t: row.closedAt,
            kind: "user_key" as const,
            id: row.id,
            settled: settledByConsoleClock(row.closedAt, read),
            entry: {
              kind: "user_key" as const,
              enrollmentId: row.activationId,
              userKeyId: row.id,
              userKeyThumbprint: row.thumbprint,
              revokedAt: row.closedAt.toISOString(),
            },
          },
        ]
      : [],
  )
}

async function credentialEntries(read: SourceRead): Promise<Positioned[]> {
  const e = userCredentialEventTable
  const key: Key = { instant: feedInstant(e.occurredAt), kind: null, id: e.id }
  const rows = await db()
    .select({
      id: e.id,
      userId: e.userId,
      credentialVersion: e.credentialVersion,
      tokensValidAfter: e.tokensValidAfter,
      occurredAt: e.occurredAt,
    })
    .from(e)
    .where(and(eq(e.tenantId, read.tenantId), inRange(key, read.range)))
    .orderBy(...ordered(key, read.direction))
    .limit(read.limit)
  return rows.map((row) => ({
    t: row.occurredAt,
    kind: "user_credentials" as const,
    id: row.id,
    settled: settledByConsoleClock(row.occurredAt, read),
    entry: {
      kind: "user_credentials" as const,
      userId: row.userId,
      credentialVersion: row.credentialVersion,
      tokensValidAfter: row.tokensValidAfter ? CredentialVersion.formatEpoch(row.tokensValidAfter) : null,
      revokedAt: row.occurredAt.toISOString(),
    },
  }))
}

export const FEED_SOURCES: Readonly<Record<FeedStream, (read: SourceRead) => Promise<Positioned[]>>> = {
  bot: botEntries,
  enrollment: enrollmentEntries,
  user_credentials: credentialEntries,
  user_key: userKeyEntries,
}
