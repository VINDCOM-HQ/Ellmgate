import { z } from "zod"
import { and, desc, eq, getTableColumns, sql, type SQL } from "drizzle-orm"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { AuditLogFilters, auditLogConditions, auditLogFilterSummary } from "#lib/server/audit-log-filters.ts"
import { auditSourceOf } from "#lib/audit-source.ts"
import { auditActorView } from "#lib/server/audit-actor-view.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { decodePageCursor, invalidCursor, keysetPage, microsecondInstant, pageResponse } from "#lib/server/paginate.ts"
import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { RequestHandler } from "./$types"

const PAGE_KIND = "audit-trail"

const ListQuery = AuditLogFilters.ListQuery

const positionSql = sql<string>`to_char(${auditTrailTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function olderThan(cursor: string | undefined): SQL | undefined {
  if (cursor === undefined) return undefined
  const [position, id] = decodePageCursor(cursor, PAGE_KIND)
  const at = microsecondInstant(position)
  const parsedId = z.string().uuid().safeParse(id)
  if (!parsedId.success) throw invalidCursor()
  return sql`(${auditTrailTable.createdAt}, ${auditTrailTable.id}) < (${at}::timestamptz, ${parsedId.data}::uuid)`
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, AUDIT_TRAIL_VIEW_PERMISSIONS)
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))

    const rows = await db()
      .select({ ...getTableColumns(auditTrailTable), position: positionSql })
      .from(auditTrailTable)
      .where(and(eq(auditTrailTable.tenantId, auth.tenantId), olderThan(query.cursor), ...auditLogConditions(query)))
      .orderBy(desc(auditTrailTable.createdAt), desc(auditTrailTable.id))
      .limit(query.limit + 1)

    const page = keysetPage(rows, query.limit, { kind: PAGE_KIND, key: (row) => [row.position, row.id] })
    await auditLog(auth, request, 200, {
      forceLog: true,
      resource: "audit_trail",
      action: "read",
      details: auditLogFilterSummary(query),
    })
    return pageResponse({
      data: page.data.map(({ position: _position, ...entry }) => ({
        ...entry,
        source: auditSourceOf(entry),
        actor: auditActorView(entry, auth.tenantId),
      })),
      nextCursor: page.nextCursor,
    })
  } catch (e) {
    return handleError(e)
  }
}
