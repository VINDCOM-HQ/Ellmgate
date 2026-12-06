import { and, asc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { departmentTable, roleTable, sessionExportGrantTable, userTable } from "#schema"
import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { ExportGrant } from "./access"
import { validationError } from "@vindcom/platform-core/http/api-error"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export type StoredGrant = ExportGrant & { readonly exportId: string }

const CANDIDATE_LIMIT = 50
const SERVICE_AUTH_SOURCE = "service"

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

async function countExisting(
  tenantId: string,
  ids: readonly string[],
  table: typeof userTable | typeof roleTable | typeof departmentTable,
): Promise<number> {
  if (ids.length === 0) return 0
  const rows = await db()
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), inArray(table.id, [...ids])))
  return rows.length
}

function supportGrants(audience: SessionExport.Audience, policy: SessionExport.Policy): ExportGrant[] {
  if (audience.users.length > 0 || audience.departments.length > 0) {
    throw validationError("audience", "A support export can only be shared with the configured support roles")
  }
  if (policy.supportRoleIds.length === 0) throw validationError("audience.roles", "No support roles are configured")
  const requested = audience.roles.length > 0 ? unique(audience.roles) : policy.supportRoleIds
  if (requested.some((roleId) => !policy.supportRoleIds.includes(roleId))) {
    throw validationError("audience.roles", "A support export can only be shared with the configured support roles")
  }
  return requested.map((subjectId) => ({
    subjectType: "role" as const,
    subjectId,
    includeSubDepartments: false,
    access: audience.access,
  }))
}

function standardGrants(
  audience: SessionExport.Audience,
  policy: SessionExport.Policy,
  ownerUserId: string,
): ExportGrant[] {
  if (audience.users.length > 0 && !policy.audience.users)
    throw validationError("audience.users", "Sharing with users is disabled")
  if (audience.roles.length > 0 && !policy.audience.roles)
    throw validationError("audience.roles", "Sharing with roles is disabled")
  if (audience.departments.length > 0 && !policy.audience.departments) {
    throw validationError("audience.departments", "Sharing with departments is disabled")
  }
  if (audience.departments.some((entry) => entry.includeSubDepartments) && !policy.audience.includeSubDepartments) {
    throw validationError("audience.departments", "Including sub-departments is disabled")
  }
  const departmentIds = unique(audience.departments.map((entry) => entry.id))
  const departments = departmentIds.map((id) => ({
    subjectType: "department" as const,
    subjectId: id,
    includeSubDepartments: audience.departments.some((entry) => entry.id === id && entry.includeSubDepartments),
    access: audience.access,
  }))
  return [
    ...unique(audience.users)
      .filter((id) => id !== ownerUserId)
      .map((subjectId) => ({
        subjectType: "user" as const,
        subjectId,
        includeSubDepartments: false,
        access: audience.access,
      })),
    ...unique(audience.roles).map((subjectId) => ({
      subjectType: "role" as const,
      subjectId,
      includeSubDepartments: false,
      access: audience.access,
    })),
    ...departments,
  ]
}

export async function resolveGrants(input: {
  tenantId: string
  ownerUserId: string
  purpose: SessionExport.Purpose
  audience: SessionExport.Audience
  policy: SessionExport.Policy
}): Promise<ExportGrant[]> {
  const grants =
    input.purpose === "support"
      ? supportGrants(input.audience, input.policy)
      : standardGrants(input.audience, input.policy, input.ownerUserId)

  const idsOf = (type: ExportGrant["subjectType"]) =>
    grants.filter((grant) => grant.subjectType === type).map((grant) => grant.subjectId)
  const [users, roles, departments] = [idsOf("user"), idsOf("role"), idsOf("department")]
  const [userCount, roleCount, departmentCount] = await Promise.all([
    countExisting(input.tenantId, users, userTable),
    countExisting(input.tenantId, roles, roleTable),
    countExisting(input.tenantId, departments, departmentTable),
  ])
  if (userCount !== users.length || roleCount !== roles.length || departmentCount !== departments.length) {
    throw validationError("audience", "The audience contains an unknown user, role or department")
  }
  return grants
}

export async function replaceGrants(
  tx: TenantExecutor,
  tenantId: string,
  exportId: string,
  grants: readonly ExportGrant[],
): Promise<void> {
  await tx
    .delete(sessionExportGrantTable)
    .where(and(eq(sessionExportGrantTable.tenantId, tenantId), eq(sessionExportGrantTable.exportId, exportId)))
  if (grants.length === 0) return
  await tx.insert(sessionExportGrantTable).values(
    grants.map((grant) => ({
      tenantId,
      exportId,
      subjectType: grant.subjectType,
      subjectId: grant.subjectId,
      includeSubDepartments: grant.includeSubDepartments,
      access: grant.access,
    })),
  )
}

function toStoredGrant(row: typeof sessionExportGrantTable.$inferSelect): StoredGrant | null {
  const subjectType = row.subjectType
  const access = row.access
  if (subjectType !== "user" && subjectType !== "role" && subjectType !== "department") return null
  if (access !== "view") return null
  return {
    exportId: row.exportId,
    subjectType,
    subjectId: row.subjectId,
    includeSubDepartments: row.includeSubDepartments,
    access,
  }
}

export async function loadGrants(
  tx: TenantExecutor,
  tenantId: string,
  exportIds: readonly string[],
): Promise<StoredGrant[]> {
  if (exportIds.length === 0) return []
  const rows = await tx
    .select()
    .from(sessionExportGrantTable)
    .where(
      and(eq(sessionExportGrantTable.tenantId, tenantId), inArray(sessionExportGrantTable.exportId, [...exportIds])),
    )
  return rows.flatMap((row) => {
    const grant = toStoredGrant(row)
    return grant ? [grant] : []
  })
}

function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (match) => `\\${match}`)}%`
}

export async function listAudienceCandidates(input: {
  tenantId: string
  query: string
  policy: SessionExport.Policy
  excludeUserId: string | null
}) {
  const pattern = likePattern(input.query)
  const [users, roles, departments] = await Promise.all([
    input.policy.audience.users
      ? db()
          .select({ id: userTable.id, displayName: userTable.displayName, email: userTable.email })
          .from(userTable)
          .where(
            and(
              eq(userTable.tenantId, input.tenantId),
              eq(userTable.enabled, true),
              isNull(userTable.suspendedAt),
              ne(userTable.authSource, SERVICE_AUTH_SOURCE),
              input.excludeUserId ? ne(userTable.id, input.excludeUserId) : sql`true`,
              or(ilike(userTable.displayName, pattern), ilike(userTable.email, pattern)),
            ),
          )
          .orderBy(asc(userTable.displayName))
          .limit(CANDIDATE_LIMIT)
      : Promise.resolve([]),
    input.policy.audience.roles
      ? db()
          .select({ id: roleTable.id, name: roleTable.name })
          .from(roleTable)
          .where(and(eq(roleTable.tenantId, input.tenantId), ilike(roleTable.name, pattern)))
          .orderBy(asc(roleTable.name))
          .limit(CANDIDATE_LIMIT)
      : Promise.resolve([]),
    input.policy.audience.departments
      ? db()
          .select({ id: departmentTable.id, name: departmentTable.name, code: departmentTable.code })
          .from(departmentTable)
          .where(
            and(
              eq(departmentTable.tenantId, input.tenantId),
              eq(departmentTable.status, "active"),
              ilike(departmentTable.name, pattern),
            ),
          )
          .orderBy(asc(departmentTable.name))
          .limit(CANDIDATE_LIMIT)
      : Promise.resolve([]),
  ])
  const supportRoles = roles.filter((role) => input.policy.supportRoleIds.includes(role.id))
  return { users, roles, departments, supportRoles }
}
