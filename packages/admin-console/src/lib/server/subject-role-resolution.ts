import { eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { matchRolesForGroups, type RoleGroupMembership } from "./role-matching"
import { attachAssignedSubjects, loadActiveSubjectAssignments } from "./role-subject-assignments"

export type SubjectRoleResolutionInput<Role extends RoleGroupMembership & { id: string }> = {
  tenantId: string
  subjectId: string | null | undefined
  groups: readonly string[]
  roles: readonly Role[]
}

export async function matchRolesForTenantSubject<Role extends RoleGroupMembership & { id: string }>(
  input: SubjectRoleResolutionInput<Role>,
): Promise<Role[]> {
  const assignedByRoleId = await loadActiveSubjectAssignments({
    tenantId: input.tenantId,
    subjectId: input.subjectId,
    roleIds: input.roles.map((role) => role.id),
  })
  return matchRolesForGroups(attachAssignedSubjects(input.roles, assignedByRoleId), input.groups, input.subjectId)
}

export async function loadTenantRolesForSubject(input: {
  tenantId: string
  subjectId: string | null | undefined
  groups: readonly string[]
}) {
  const roles = await db()
    .select({
      id: roleTable.id,
      idpGroupIds: roleTable.idpGroupIds,
      entraGroupIds: roleTable.entraGroupIds,
      applicability: roleTable.applicability,
      permissions: roleTable.permissions,
    })
    .from(roleTable)
    .where(eq(roleTable.tenantId, input.tenantId))

  return matchRolesForTenantSubject({
    tenantId: input.tenantId,
    subjectId: input.subjectId,
    groups: input.groups,
    roles,
  })
}

export async function resolveMatchedRoleIdsForSubject(input: {
  tenantId: string
  subjectId: string | null | undefined
  groups: readonly string[]
}): Promise<string[]> {
  const matched = await loadTenantRolesForSubject(input)
  return matched.map((role) => role.id)
}
