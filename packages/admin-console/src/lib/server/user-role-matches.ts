import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { roleSubjectAssignmentTable, roleTable, userTable } from "#schema"
import { roleAppliesToSubject, type RoleGroupMembership } from "./role-matching"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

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
      const groups = ReservedGroups.forSubject({ isOwner: user.isOwner, externalGroups: user.idpGroupsSnapshot })
      const context = { groups: new Set(groups), subjectId: user.idpUserId.trim() }
      const matched = rolesWithSubjects.filter((role) => roleAppliesToSubject(role, context)).map((role) => role.id)
      return [user.id, matched]
    }),
  )
}

function loadRoles(tenantId: string): Promise<RoleMatchRole[]> {
  return db()
    .select({
      id: roleTable.id,
      applicability: roleTable.applicability,
      idpGroupIds: roleTable.idpGroupIds,
      entraGroupIds: roleTable.entraGroupIds,
      permissions: roleTable.permissions,
    })
    .from(roleTable)
    .where(eq(roleTable.tenantId, tenantId))
    .then((roles) =>
      roles.map((role) => ({ ...role, permissions: (role.permissions ?? {}) as Record<string, unknown> })),
    )
}

function activeAssignments(tenantId: string, subjectId?: string): Promise<RoleMatchAssignment[]> {
  return db()
    .select({ roleId: roleSubjectAssignmentTable.roleId, subjectId: roleSubjectAssignmentTable.subjectId })
    .from(roleSubjectAssignmentTable)
    .where(
      and(
        eq(roleSubjectAssignmentTable.tenantId, tenantId),
        eq(roleSubjectAssignmentTable.status, "active"),
        subjectId === undefined ? undefined : eq(roleSubjectAssignmentTable.subjectId, subjectId),
      ),
    )
}

const roleMatchUserColumns = {
  id: userTable.id,
  idpUserId: userTable.idpUserId,
  idpGroupsSnapshot: userTable.idpGroupsSnapshot,
  isOwner: userTable.isOwner,
}

export async function loadMatchedRoleIdsByUser(tenantId: string): Promise<Map<string, string[]>> {
  const [users, roles, assignments] = await Promise.all([
    db().select(roleMatchUserColumns).from(userTable).where(eq(userTable.tenantId, tenantId)),
    loadRoles(tenantId),
    activeAssignments(tenantId),
  ])
  return matchedRoleIdsByUser(users, roles, assignments)
}

export async function loadMatchedRoleIdsForUser(tenantId: string, userId: string): Promise<string[]> {
  const [user] = await db()
    .select(roleMatchUserColumns)
    .from(userTable)
    .where(and(eq(userTable.id, userId), eq(userTable.tenantId, tenantId)))
    .limit(1)
  if (!user) return []
  const [roles, assignments] = await Promise.all([
    loadRoles(tenantId),
    activeAssignments(tenantId, user.idpUserId.trim()),
  ])
  return matchedRoleIdsByUser([user], roles, assignments).get(user.id) ?? []
}
