import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { getMergedPermissionFlags, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { listUserIdsInDepartments } from "#lib/server/observability-access.ts"

const DIRECTORY_WIDE_FLAGS = [
  "manage_users",
  "manage_role_assignments",
  "manage_admin_roles",
  "manage_roles",
  "manage_departments",
  "view_all_usage",
  "view_configuration",
] as const

export function hasDirectoryWideAccess(flags: Record<string, boolean>): boolean {
  return DIRECTORY_WIDE_FLAGS.some((flag) => flags[flag] === true)
}

async function scopedDepartmentIds(auth: AuthContext): Promise<string[]> {
  try {
    return (await resolveAllowedDepartmentIds(auth)) ?? []
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return []
    throw error
  }
}

export async function resolveUserDirectoryUserIds(auth: AuthContext): Promise<ReadonlySet<string> | null> {
  const flags = await getMergedPermissionFlags(auth)
  if (hasDirectoryWideAccess(flags)) return null
  const [departmentIds, ownRow] = await Promise.all([scopedDepartmentIds(auth), resolveActorUserId(auth)])
  const memberIds = await listUserIdsInDepartments(auth.tenantId, departmentIds)
  return new Set([...memberIds, ...(ownRow === null ? [] : [ownRow])])
}

export function isVisibleInDirectory(scope: ReadonlySet<string> | null, userId: string): boolean {
  return scope === null || scope.has(userId)
}
