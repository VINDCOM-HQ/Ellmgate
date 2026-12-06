import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { roleSubjectAssignmentTable } from "#schema"

export async function loadActiveSubjectAssignments(input: {
  tenantId: string
  subjectId: string | null | undefined
  roleIds: readonly string[]
}): Promise<Map<string, string[]>> {
  const assignedByRoleId = new Map<string, string[]>()
  const subjectId = input.subjectId?.trim()
  if (!subjectId || input.roleIds.length === 0) return assignedByRoleId

  const rows = await db()
    .select({
      roleId: roleSubjectAssignmentTable.roleId,
      subjectId: roleSubjectAssignmentTable.subjectId,
    })
    .from(roleSubjectAssignmentTable)
    .where(
      and(
        eq(roleSubjectAssignmentTable.tenantId, input.tenantId),
        eq(roleSubjectAssignmentTable.subjectId, subjectId),
        eq(roleSubjectAssignmentTable.status, "active"),
        inArray(roleSubjectAssignmentTable.roleId, [...input.roleIds]),
      ),
    )

  for (const row of rows) {
    const existing = assignedByRoleId.get(row.roleId) ?? []
    existing.push(row.subjectId)
    assignedByRoleId.set(row.roleId, existing)
  }
  return assignedByRoleId
}

export function attachAssignedSubjects<Role extends { id: string }>(
  roles: readonly Role[],
  assignedByRoleId: ReadonlyMap<string, string[]>,
): (Role & { assignedSubjectIds: string[] })[] {
  return roles.map((role) => ({ ...role, assignedSubjectIds: assignedByRoleId.get(role.id) ?? [] }))
}
