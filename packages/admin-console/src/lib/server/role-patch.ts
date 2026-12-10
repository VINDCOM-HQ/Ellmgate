import { friendlyRoleError } from "#lib/role-form.ts"
import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { roleTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { RoleChangeAuthority } from "#lib/server/role-change-authority.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { validateRoleApplicability } from "#lib/server/role-applicability-validation.ts"
import { ConsoleAccessHolders } from "#lib/server/console-access-holders.ts"
import {
  activeSubjectIds,
  adminRoleWouldLoseLastAssignment,
  applyAssignmentPlan,
  loadRoleAssignmentRows,
  planSubjectAssignments,
  resolveAssignableSubjects,
  type AssignableSubject,
  type AssignmentPlan,
} from "#lib/server/role-subject-assignment-admin.ts"
import {
  assertAssigneesMatchApplicability,
  assertDepartmentScopeInTenant,
  assertScopeFitsFlags,
  isUniqueViolation,
  roleFlags,
  roleWriteFields,
  storedAdvisorPolicy,
  storedDepartmentScopeId,
  updatedRolePermissions,
} from "#lib/server/role-write.ts"

export const updateRoleSchema = z
  .object({
    name: roleWriteFields.name,
    entraGroupIds: roleWriteFields.entraGroupIds,
    idpGroupIds: roleWriteFields.idpGroupIds,
    permissions: roleWriteFields.permissions,
    effortPolicy: roleWriteFields.effortPolicy,
    departmentScopeId: roleWriteFields.departmentScopeId,
    advisorPolicy: roleWriteFields.advisorPolicy,
    applicability: roleWriteFields.applicability,
    assignedUserIds: roleWriteFields.assignedUserIds,
  })
  .strict()
  .partial()

export type RoleUpdate = z.infer<typeof updateRoleSchema>
export type RoleRow = typeof roleTable.$inferSelect
export type Tx = ConsoleAccessHolders.Transaction

type GroupFields = Partial<Pick<RoleRow, "idpGroupIds" | "entraGroupIds">>

export type Patched = {
  readonly current: RoleRow
  readonly updated: RoleRow | undefined
  readonly plan: AssignmentPlan | null
  readonly subjects: readonly AssignableSubject[] | null
  readonly activeAfter: readonly string[]
}

function groupFieldsFor(body: RoleUpdate): GroupFields {
  if (body.idpGroupIds && !body.entraGroupIds) return { idpGroupIds: body.idpGroupIds, entraGroupIds: body.idpGroupIds }
  if (body.entraGroupIds && !body.idpGroupIds)
    return { idpGroupIds: body.entraGroupIds, entraGroupIds: body.entraGroupIds }
  return {
    ...(body.idpGroupIds ? { idpGroupIds: body.idpGroupIds } : {}),
    ...(body.entraGroupIds ? { entraGroupIds: body.entraGroupIds } : {}),
  }
}

function sameMembers(left: readonly string[] | null | undefined, right: readonly string[] | null | undefined): boolean {
  const sorted = (values: readonly string[] | null | undefined) => [...(values ?? [])].sort().join("\n")
  return sorted(left) === sorted(right)
}

function membershipChanged(current: RoleRow, body: RoleUpdate, groups: GroupFields, plan: AssignmentPlan | null) {
  const applicability = body.applicability !== undefined && body.applicability !== current.applicability
  const idpGroups = groups.idpGroupIds !== undefined && !sameMembers(groups.idpGroupIds, current.idpGroupIds)
  const entraGroups = groups.entraGroupIds !== undefined && !sameMembers(groups.entraGroupIds, current.entraGroupIds)
  const assignments = plan !== null && plan.insert.length + plan.reactivate.length + plan.revoke.length > 0
  return applicability || idpGroups || entraGroups || assignments
}

export async function loadRole(executor: Pick<Tx, "select">, tenantId: string, roleId: string): Promise<RoleRow | undefined> {
  const [role] = await executor
    .select()
    .from(roleTable)
    .where(and(eq(roleTable.id, roleId), eq(roleTable.tenantId, tenantId)))
    .limit(1)
  return role
}

async function planAssignments(tx: Tx, tenantId: string, current: RoleRow, body: RoleUpdate) {
  const existingAssignments = await loadRoleAssignmentRows(tx, tenantId, current.id)
  const activeBefore = activeSubjectIds(existingAssignments)
  const subjects =
    body.assignedUserIds === undefined ? null : await resolveAssignableSubjects(tx, tenantId, body.assignedUserIds)
  const plan = subjects
    ? planSubjectAssignments(
        existingAssignments,
        subjects.map((subject) => subject.subjectId),
      )
    : null
  const activeAfter = plan?.activeAfter ?? activeBefore
  if (adminRoleWouldLoseLastAssignment(current, activeBefore, activeAfter)) {
    throw new ApiError(409, friendlyRoleError("admin_role_requires_assignment"), "admin_role_requires_assignment")
  }
  return { subjects, plan, activeAfter }
}

export async function patchRole(
  tx: Tx,
  auth: AuthContext,
  request: Request,
  roleId: string,
  body: RoleUpdate,
): Promise<Patched | null> {
  const current = await loadRole(tx, auth.tenantId, roleId)
  if (!current) return null
  const applicability = body.applicability ?? current.applicability
  assertAssigneesMatchApplicability(applicability, body.assignedUserIds)
  const { subjects, plan, activeAfter } = await planAssignments(tx, auth.tenantId, current, body)
  const groupFields = groupFieldsFor(body)
  const permissions = updatedRolePermissions(body, current.permissions)
  const scopeChanged =
    body.departmentScopeId !== undefined && body.departmentScopeId !== storedDepartmentScopeId(current.permissions)
  const advisorChanged =
    body.advisorPolicy !== undefined &&
    JSON.stringify(body.advisorPolicy) !== JSON.stringify(storedAdvisorPolicy(current.permissions))

  await RoleChangeAuthority.enforce(
    auth,
    request,
    {
      before: current.permissions,
      after: permissions ?? current.permissions,
      system: current.isSystem,
      renamed: body.name !== undefined && body.name !== current.name,
      permissionsChanged:
        scopeChanged ||
        advisorChanged ||
        (body.permissions !== undefined &&
          !RoleChangeAuthority.sameFlags(roleFlags(current.permissions), body.permissions)),
      membershipChanged: membershipChanged(current, body, groupFields, plan),
    },
    current.id,
  )

  const validation = validateRoleApplicability({
    applicability,
    entraGroupIds: groupFields.entraGroupIds ?? current.entraGroupIds,
    idpGroupIds: groupFields.idpGroupIds ?? current.idpGroupIds,
    assignedSubjectIds: activeAfter,
    permissions: body.permissions ?? roleFlags(current.permissions),
    isSystem: current.isSystem,
    name: body.name ?? current.name,
  })
  if (!validation.ok) {
    throw new ApiError(400, friendlyRoleError(validation.reasonCode), validation.reasonCode)
  }

  assertScopeFitsFlags(permissions)
  if (scopeChanged) await assertDepartmentScopeInTenant(auth.tenantId, body.departmentScopeId)
  await ConsoleAccessHolders.guard(
    auth.tenantId,
    ConsoleAccessHolders.withRole({
      id: current.id,
      permissions: (permissions ?? current.permissions ?? {}) as Record<string, unknown>,
      applicability: validation.applicability,
      idpGroupIds: groupFields.idpGroupIds ?? current.idpGroupIds ?? [],
      entraGroupIds: groupFields.entraGroupIds ?? current.entraGroupIds ?? [],
      assignedSubjectIds: activeAfter,
    }),
  )

  const [updated] = await tx
    .update(roleTable)
    .set({
      ...(body.name === undefined ? {} : { name: body.name }),
      ...groupFields,
      ...(permissions === undefined ? {} : { permissions }),
      applicability: validation.applicability,
    })
    .where(and(eq(roleTable.id, current.id), eq(roleTable.tenantId, auth.tenantId)))
    .returning()
  if (updated && plan) {
    await applyAssignmentPlan(tx, { tenantId: auth.tenantId, roleId: current.id, plan, assignedBy: auth.userId })
  }
  return { current, updated, plan, subjects, activeAfter }
}

export function renameConflict(error: unknown): never {
  if (isUniqueViolation(error)) throw new ApiError(409, friendlyRoleError("role_name_taken"), "role_name_taken")
  throw error
}
