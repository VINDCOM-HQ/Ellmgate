import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { sessionExportGrantTable, sessionExportTable, userTable } from "#schema"
import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { ExportActor, ExportRecord } from "./access"
import { loadGrants, type StoredGrant } from "./grants"

export type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
export type ExportRow = typeof sessionExportTable.$inferSelect
export type NewExportRow = typeof sessionExportTable.$inferInsert

const LIST_LIMIT = 200

export function toRecord(row: ExportRow): ExportRecord {
  return {
    ownerUserId: row.ownerUserId,
    purpose: toPurpose(row.purpose),
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    legalHold: row.legalHold,
  }
}

export function toPurpose(value: string): SessionExport.Purpose {
  return value === "support" || value === "archive" ? value : "colleague"
}

export async function inTenant<T>(tenantId: string, run: (tx: TenantExecutor) => Promise<T>): Promise<T> {
  return withTenantDbTransaction(tenantId, run)
}

export async function selectExport(tx: TenantExecutor, tenantId: string, exportId: string): Promise<ExportRow | null> {
  const [row] = await tx
    .select()
    .from(sessionExportTable)
    .where(and(eq(sessionExportTable.tenantId, tenantId), eq(sessionExportTable.id, exportId)))
    .limit(1)
  return row ?? null
}

export async function loadExportWithGrants(
  tenantId: string,
  exportId: string,
): Promise<{ row: ExportRow; grants: StoredGrant[] } | null> {
  return inTenant(tenantId, async (tx) => {
    const row = await selectExport(tx, tenantId, exportId)
    if (!row) return null
    return { row, grants: await loadGrants(tx, tenantId, [exportId]) }
  })
}

export async function findByIdempotencyKey(
  tx: TenantExecutor,
  tenantId: string,
  ownerUserId: string,
  key: string,
): Promise<ExportRow | null> {
  const [row] = await tx
    .select()
    .from(sessionExportTable)
    .where(
      and(
        eq(sessionExportTable.tenantId, tenantId),
        eq(sessionExportTable.ownerUserId, ownerUserId),
        eq(sessionExportTable.idempotencyKey, key),
      ),
    )
    .limit(1)
  return row ?? null
}

function grantCandidateCondition(actor: ExportActor): SQL {
  const clauses: SQL[] = []
  if (actor.userId) {
    clauses.push(
      and(eq(sessionExportGrantTable.subjectType, "user"), eq(sessionExportGrantTable.subjectId, actor.userId)) ??
        sql`false`,
    )
  }
  if (actor.roleIds.length > 0) {
    clauses.push(
      and(
        eq(sessionExportGrantTable.subjectType, "role"),
        inArray(sessionExportGrantTable.subjectId, [...actor.roleIds]),
      ) ?? sql`false`,
    )
  }
  if (actor.departmentAncestry.length > 0) {
    clauses.push(
      and(
        eq(sessionExportGrantTable.subjectType, "department"),
        inArray(sessionExportGrantTable.subjectId, [...actor.departmentAncestry]),
      ) ?? sql`false`,
    )
  }
  return clauses.length > 0 ? (or(...clauses) ?? sql`false`) : sql`false`
}

export type ListScope = "mine" | "shared" | "all"

export async function listExportRows(
  actor: ExportActor,
  scope: ListScope,
): Promise<{ rows: ExportRow[]; grants: StoredGrant[] }> {
  return inTenant(actor.tenantId, async (tx) => {
    const base = eq(sessionExportTable.tenantId, actor.tenantId)
    let rows: ExportRow[] = []
    if (scope === "mine") {
      rows = actor.userId
        ? await tx
            .select()
            .from(sessionExportTable)
            .where(and(base, eq(sessionExportTable.ownerUserId, actor.userId)))
            .orderBy(desc(sessionExportTable.createdAt))
            .limit(LIST_LIMIT)
        : []
    } else if (scope === "all") {
      rows = await tx
        .select()
        .from(sessionExportTable)
        .where(base)
        .orderBy(desc(sessionExportTable.createdAt))
        .limit(LIST_LIMIT)
    } else {
      const candidates = tx
        .selectDistinct({ exportId: sessionExportGrantTable.exportId })
        .from(sessionExportGrantTable)
        .where(and(eq(sessionExportGrantTable.tenantId, actor.tenantId), grantCandidateCondition(actor)))
      rows = await tx
        .select()
        .from(sessionExportTable)
        .where(
          and(
            base,
            inArray(sessionExportTable.id, candidates),
            sql`${sessionExportTable.revokedAt} IS NULL`,
            sql`${sessionExportTable.expiresAt} > ${sqlNow()}`,
          ),
        )
        .orderBy(desc(sessionExportTable.createdAt))
        .limit(LIST_LIMIT)
    }
    const grants = await loadGrants(
      tx,
      actor.tenantId,
      rows.map((row) => row.id),
    )
    return { rows, grants }
  })
}

export type OwnerInfo = { readonly id: string; readonly email: string; readonly displayName: string }

export async function loadOwners(tenantId: string, ownerIds: readonly string[]): Promise<Map<string, OwnerInfo>> {
  const ids = [...new Set(ownerIds)]
  if (ids.length === 0) return new Map()
  const rows = await db()
    .select({ id: userTable.id, email: userTable.email, displayName: userTable.displayName })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, ids)))
  return new Map(rows.map((row) => [row.id, row]))
}
