import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { roleSubjectAssignmentTable, roleTable, userTable } from "#schema"
import { roleAppliesToSubject, type RoleGroupMembership } from "./role-matching"
import { LocalAuth } from "./local-auth"

export type RoleMatchUser = {
  readonly id: string
  readonly idpUserId: string
  readonly idpGroupsSnapshot: readonly string[] | null
  readonly isOwner?: boolean
}

export type RoleMatchRole = RoleGroupMembership & { readonly id: string }

export type RoleMatchAssignment = {
  readonly roleId: string
  readonly subjectId: string
}

export function matchedRoleIdsByUser(
  users: readonly RoleMatchUser[],
  roles: readonly RoleMatchRole[],
  assignments: readonly RoleMatchAssignment[],
): Map<string, string[]> {
  const rolesWithSubjects = roles.map((role) => ({
    ...role,
    assignedSubjectIds: assignments.filter((row) => row.roleId === role.id).map((row) => row.subjectId),
  }))
  return new Map(
    users.map((user) => {
      const groups = [...(user.isOwner ? [LocalAuth.LOCAL_ADMIN_GROUP] : []), ...(user.idpGroupsSnapshot ?? [])]
      const context = { groups: new Set(groups), subjectId: user.idpUserId.trim() }
      const matched = rolesWithSubjects.filter((role) => roleAppliesToSubject(role, context)).map((role) => role.id)
      return [user.id, matched]
    }),
  )
}

export async function loadMatchedRoleIdsByUser(tenantId: string): Promise<Map<string, string[]>> {
  const [users, roles, assignments] = await Promise.all([
    db()
      .select({
        id: userTable.id,
        idpUserId: userTable.idpUserId,
        idpGroupsSnapshot: userTable.idpGroupsSnapshot,
        isOwner: userTable.isOwner,
      })
      .from(userTable)
      .where(eq(userTable.tenantId, tenantId)),
    db()
      .select({
        id: roleTable.id,
        applicability: roleTable.applicability,
        idpGroupIds: roleTable.idpGroupIds,
        entraGroupIds: roleTable.entraGroupIds,
        permissions: roleTable.permissions,
      })
      .from(roleTable)
      .where(eq(roleTable.tenantId, tenantId)),
    db()
      .select({ roleId: roleSubjectAssignmentTable.roleId, subjectId: roleSubjectAssignmentTable.subjectId })
      .from(roleSubjectAssignmentTable)
      .where(and(eq(roleSubjectAssignmentTable.tenantId, tenantId), eq(roleSubjectAssignmentTable.status, "active"))),
  ])
  return matchedRoleIdsByUser(
    users,
    roles.map((role) => ({ ...role, permissions: (role.permissions ?? {}) as Record<string, unknown> })),
    assignments,
  )
}
