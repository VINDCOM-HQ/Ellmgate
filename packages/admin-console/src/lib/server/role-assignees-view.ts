import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { ApiError, parseInput } from "#lib/server/api-utils.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { listRoleAssignees, type AssignedUser } from "#lib/server/role-subject-assignment-admin.ts"
import { isVisibleInDirectory, resolveUserDirectoryUserIds } from "#lib/server/user-directory-scope.ts"

export type VisibleRoleAssignees = {
  readonly roleId: string
  readonly users: readonly AssignedUser[]
  readonly hiddenUserCount: number
  readonly unmatchedSubjectCount: number
}

export async function loadVisibleRoleAssignees(
  auth: AuthContext,
  roleIdParam: string | undefined,
): Promise<VisibleRoleAssignees> {
  const roleId = parseInput(z.string().uuid(), roleIdParam)
  const [role] = await db()
    .select({ id: roleTable.id })
    .from(roleTable)
    .where(and(eq(roleTable.id, roleId), eq(roleTable.tenantId, auth.tenantId)))
    .limit(1)
  if (!role) throw new ApiError(404, "Role not found", "not_found")

  const [assignees, scope] = await Promise.all([
    listRoleAssignees(auth.tenantId, role.id),
    resolveUserDirectoryUserIds(auth),
  ])
  const users = assignees.users.filter((user) => isVisibleInDirectory(scope, user.id))
  return {
    roleId: role.id,
    users,
    hiddenUserCount: assignees.users.length - users.length,
    unmatchedSubjectCount: assignees.unmatchedSubjectCount,
  }
}
