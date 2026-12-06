import { eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { requireAuth, type AuthContext } from "#lib/server/auth.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { matchRolesForTenantSubject } from "#lib/server/subject-role-resolution.ts"
import { getDepartmentById, getDepartmentSubtreeIds } from "#lib/server/department-utils.ts"
import { PermissionGate } from "#lib/server/permission-gate.ts"
import { effectiveConsoleFlags } from "#lib/role-permission-catalogue.ts"
import { mergedDepartmentScope, type MergedDepartmentScope } from "#lib/department-scope.ts"

export interface MergedPermissions {
  flags: Record<string, boolean>
  departmentScopeId: string | null
  departmentScopeConflict?: boolean
}

type RawPermissions = { readonly flags: Record<string, boolean> } & MergedDepartmentScope

async function rawPermissions(auth: AuthContext): Promise<RawPermissions> {
  const roles = await db()
    .select({
      id: roleTable.id,
      permissions: roleTable.permissions,
      idpGroupIds: roleTable.idpGroupIds,
      entraGroupIds: roleTable.entraGroupIds,
      applicability: roleTable.applicability,
    })
    .from(roleTable)
    .where(eq(roleTable.tenantId, auth.tenantId))

  const matched = await matchRolesForTenantSubject({
    tenantId: auth.tenantId,
    subjectId: roleSubjectOf(auth),
    groups: auth.roles,
    roles,
  })
  return { flags: PermissionGate.mergedFlags(matched), ...mergedDepartmentScope(matched) }
}

async function mergedPermissions(auth: AuthContext): Promise<MergedPermissions> {
  const raw = await rawPermissions(auth)
  return {
    flags: effectiveConsoleFlags(raw.flags),
    departmentScopeId: raw.departmentScopeId,
    departmentScopeConflict: raw.departmentScopeConflict,
  }
}

async function requireAnyOf(request: Request, permissions: readonly string[]): Promise<AuthContext> {
  const auth = await requireAuth(request)
  if (auth.delegation) throw new ApiError(401, "Authentication failed")
  const verdict = PermissionGate.verdict((await rawPermissions(auth)).flags, permissions)
  if (verdict === "allowed") return auth
  throw PermissionGate.refusal(verdict, permissions)
}

export async function requirePermission(request: Request, permission: string): Promise<AuthContext> {
  return requireAnyOf(request, [permission])
}

export async function requireAnyPermission(request: Request, permissions: readonly string[]): Promise<AuthContext> {
  return requireAnyOf(request, permissions)
}

export async function getMergedPermissions(auth: AuthContext): Promise<MergedPermissions> {
  return mergedPermissions(auth)
}

export async function getMergedPermissionFlags(auth: AuthContext): Promise<Record<string, boolean>> {
  const perms = await mergedPermissions(auth)
  return perms.flags
}

export async function assertDepartmentInTenant(tenantId: string, departmentId: string): Promise<void> {
  const department = await getDepartmentById(tenantId, departmentId)
  if (!department) throw new ApiError(404, "Department not found")
}

export function departmentScopeConflict(): ApiError {
  return new ApiError(
    403,
    "This account's roles give different department scopes. Ask an administrator to leave it one scoped role.",
    "department_scope_conflict",
  )
}

export function departmentScopeNotConfigured(): ApiError {
  return new ApiError(403, "No department scope is configured for this account", "department_scope_not_configured")
}

export async function resolveAllowedDepartmentIds(auth: AuthContext): Promise<string[] | null> {
  const perms = await mergedPermissions(auth)
  if (perms.flags.view_all_usage || perms.flags.manage_departments) {
    return null
  }

  if (!perms.flags.view_department_usage) {
    throw new ApiError(403, "Insufficient permissions", "forbidden", {
      details: { permission: "view_department_usage" },
    })
  }

  if (perms.departmentScopeConflict) throw departmentScopeConflict()
  if (!perms.departmentScopeId) {
    throw departmentScopeNotConfigured()
  }

  await assertDepartmentInTenant(auth.tenantId, perms.departmentScopeId)
  return getDepartmentSubtreeIds(auth.tenantId, perms.departmentScopeId)
}

export async function resolveChargebackDepartmentIds(auth: AuthContext): Promise<string[] | null> {
  const perms = await mergedPermissions(auth)
  if (perms.flags.view_all_usage || perms.flags.manage_departments) {
    return null
  }
  if (!perms.flags.export_chargeback) {
    return resolveAllowedDepartmentIds(auth)
  }
  if (perms.departmentScopeConflict) throw departmentScopeConflict()
  if (!perms.departmentScopeId) {
    return null
  }
  await assertDepartmentInTenant(auth.tenantId, perms.departmentScopeId)
  return getDepartmentSubtreeIds(auth.tenantId, perms.departmentScopeId)
}

export function filterRowsByAllowedDepartments<T extends { departmentId?: string | null }>(
  rows: T[],
  allowedDepartmentIds: string[] | null,
): T[] {
  if (!allowedDepartmentIds) return rows
  const allowed = new Set(allowedDepartmentIds)
  return rows.filter((row) => row.departmentId && allowed.has(row.departmentId))
}
