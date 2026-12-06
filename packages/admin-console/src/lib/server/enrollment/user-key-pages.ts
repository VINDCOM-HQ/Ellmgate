import { and, desc, eq, sql, type SQLWrapper } from "drizzle-orm"
import { z } from "zod"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import type { Page } from "@vindcom/platform-core/http/page"
import { db } from "#db"
import { enrollmentUserKeyBlockTable, enrollmentUserKeyTable, userTable } from "#schema"
import { decodePageCursor, invalidCursor, keysetPage, microsecondInstant } from "#lib/server/paginate.ts"
import { activationInTenant } from "./user-key-admin"

type Before = { readonly position: string; readonly id: string }

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null
}

function microseconds(column: SQLWrapper) {
  return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
}

function before(cursor: string | undefined, kind: string): Before | null {
  if (cursor === undefined) return null
  const [position, id] = decodePageCursor(cursor, kind)
  if (!z.uuid().safeParse(id).success) throw invalidCursor()
  return { position: microsecondInstant(position), id }
}

export async function userKeyPage(
  tenantId: string,
  activationId: string,
  query: EnrollmentUserKeyAdmin.UserKeyQuery,
): Promise<Page.List<EnrollmentUserKeyAdmin.UserKeyView> | null> {
  if (!(await activationInTenant(tenantId, activationId))) return null
  const kind = `enrollment-user-keys:${activationId}:${query.status ?? "all"}`
  const after = before(query.cursor, kind)
  const t = enrollmentUserKeyTable
  const rows = await db()
    .select({
      id: t.id,
      activationId: t.activationId,
      userId: t.userId,
      userEmail: userTable.email,
      userDisplayName: userTable.displayName,
      binding: t.binding,
      status: t.status,
      statusReason: t.statusReason,
      keyThumbprint: t.keyThumbprint,
      attestedAt: t.attestedAt,
      lastSeenAt: t.lastSeenAt,
      createdAt: t.createdAt,
      closedAt: t.closedAt,
      platform: t.platform,
      agentVersion: t.agentVersion,
      position: microseconds(t.createdAt),
    })
    .from(t)
    .leftJoin(userTable, and(eq(userTable.id, t.userId), eq(userTable.tenantId, t.tenantId)))
    .where(
      and(
        eq(t.tenantId, tenantId),
        eq(t.activationId, activationId),
        query.status ? eq(t.status, query.status) : undefined,
        after ? sql`(${t.createdAt}, ${t.id}) < (${after.position}::timestamptz, ${after.id}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(t.createdAt), desc(t.id))
    .limit(query.limit + 1)
  const page = keysetPage(rows, query.limit, { kind, key: (row) => [row.position, row.id] })
  return {
    data: page.data.map(({ position: _position, ...row }) => ({
      ...row,
      userEmail: row.userEmail ?? null,
      userDisplayName: row.userDisplayName ?? null,
      attestedAt: iso(row.attestedAt),
      lastSeenAt: iso(row.lastSeenAt),
      createdAt: row.createdAt.toISOString(),
      closedAt: iso(row.closedAt),
    })),
    nextCursor: page.nextCursor,
  }
}

export async function userKeyBlockPage(
  tenantId: string,
  activationId: string,
  query: EnrollmentUserKeyAdmin.BlockQuery,
): Promise<Page.List<EnrollmentUserKeyAdmin.BlockView> | null> {
  if (!(await activationInTenant(tenantId, activationId))) return null
  const kind = `enrollment-user-key-blocks:${activationId}`
  const after = before(query.cursor, kind)
  const b = enrollmentUserKeyBlockTable
  const rows = await db()
    .select({
      activationId: b.activationId,
      userId: b.userId,
      userEmail: userTable.email,
      userDisplayName: userTable.displayName,
      blockedAt: b.blockedAt,
      sourceUserKeyId: b.sourceUserKeyId,
      position: microseconds(b.blockedAt),
    })
    .from(b)
    .leftJoin(userTable, and(eq(userTable.id, b.userId), eq(userTable.tenantId, b.tenantId)))
    .where(
      and(
        eq(b.tenantId, tenantId),
        eq(b.activationId, activationId),
        after ? sql`(${b.blockedAt}, ${b.userId}) < (${after.position}::timestamptz, ${after.id}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(b.blockedAt), desc(b.userId))
    .limit(query.limit + 1)
  const page = keysetPage(rows, query.limit, { kind, key: (row) => [row.position, row.userId] })
  return {
    data: page.data.map(({ position: _position, ...row }) => ({
      ...row,
      userEmail: row.userEmail ?? null,
      userDisplayName: row.userDisplayName ?? null,
      blockedAt: row.blockedAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  }
}
