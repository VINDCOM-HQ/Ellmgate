import { friendlyRoleError } from "#lib/role-form.ts"
import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { roleTable } from "#schema"
import { requireRole, type AuthContext } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { ROLE_DIRECTORY_PERMISSIONS, ROLE_WRITE_PERMISSIONS } from "#lib/access-permissions.ts"
import { RoleChangeAuthority } from "#lib/server/role-change-authority.ts"
import { auditLog } from "#lib/server/audit.ts"
import { ApiError, parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { validateRoleApplicability } from "#lib/server/role-applicability-validation.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { ConsoleAccessHolders } from "#lib/server/console-access-holders.ts"
import { db } from "#db"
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
import type { RequestHandler } from "./$types"

const updateRoleSchema = z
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

type RoleUpdate = z.infer<typeof updateRoleSchema>
type RoleRow = typeof roleTable.$inferSelect
type Tx = ConsoleAccessHolders.Transaction

type GroupFields = Partial<Pick<RoleRow, "idpGroupIds" | "entraGroupIds">>

type Patched = {
  readonly current: RoleRow
  readonly updated: RoleRow | undefined
  readonly plan: AssignmentPlan | null
  readonly subjects: readonly AssignableSubject[] | null
  readonly activeAfter: readonly string[]
}

const NO_STORE = { "Cache-Control": "no-store" }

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

async function loadRole(executor: Pick<Tx, "select">, tenantId: string, roleId: string): Promise<RoleRow | undefined> {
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

async function patchRole(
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

function renameConflict(error: unknown): never {
  if (isUniqueViolation(error)) throw new ApiError(409, friendlyRoleError("role_name_taken"), "role_name_taken")
  throw error
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ROLE_DIRECTORY_PERMISSIONS)
    const roleId = parseInput(z.string().uuid(), params.id)
    const role = await loadRole(db(), auth.tenantId, roleId)
    if (!role) {
      return apiErrorResponse({ status: 404, message: "Role not found" }, NO_STORE)
    }
    return Response.json({ data: role }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ROLE_WRITE_PERMISSIONS)
    const roleId = parseInput(z.string().uuid(), params.id)
    const body = await parseBody(request, updateRoleSchema)

    const patched = await ConsoleAccessHolders.serialise(auth.tenantId, (tx) =>
      patchRole(tx, auth, request, roleId, body),
    ).catch(renameConflict)

    if (!patched?.updated) {
      return apiErrorResponse({ status: 404, message: "Role not found" })
    }
    const { current, updated, plan, subjects, activeAfter } = patched

    await auditLog(auth, request, 200, {
      resourceId: current.id,
      details: {
        fields: Object.keys(body),
        ...(body.advisorPolicy === undefined
          ? {}
          : {
              advisorPolicy: {
                from: storedAdvisorPolicy(current.permissions),
                to: storedAdvisorPolicy(updated.permissions),
              },
            }),
        ...(body.departmentScopeId === undefined
          ? {}
          : {
              departmentScope: {
                from: storedDepartmentScopeId(current.permissions),
                to: storedDepartmentScopeId(updated.permissions),
              },
            }),
        applicability: { from: current.applicability, to: updated.applicability },
        ...(plan && subjects
          ? {
              assignments: {
                assignedUserIds: subjects.map((subject) => subject.userId),
                added: plan.insert.length + plan.reactivate.length,
                revoked: plan.revoke.length,
              },
            }
          : {}),
      },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "roles")
    return Response.json({ data: { ...updated, assignedUserCount: activeAfter.length } })
  } catch (e) {
    return handleError(e)
  }
}

async function deleteRole(tx: Tx, auth: AuthContext, request: Request, roleId: string): Promise<RoleRow | null> {
  const existing = await loadRole(tx, auth.tenantId, roleId)
  if (!existing) return null
  if (existing.isSystem) {
    throw new ApiError(403, "Cannot delete system roles", RoleChangeAuthority.READ_ONLY_CODE)
  }
  await RoleChangeAuthority.enforce(
    auth,
    request,
    {
      before: existing.permissions,
      after: null,
      system: false,
      renamed: false,
      permissionsChanged: false,
      membershipChanged: false,
    },
    existing.id,
  )
  await ConsoleAccessHolders.guard(auth.tenantId, ConsoleAccessHolders.withoutRole(existing.id))
  await tx.delete(roleTable).where(and(eq(roleTable.id, roleId), eq(roleTable.tenantId, auth.tenantId)))
  return existing
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ROLE_WRITE_PERMISSIONS)
    const roleId = parseInput(z.string().uuid(), params.id)

    const deleted = await ConsoleAccessHolders.serialise(auth.tenantId, (tx) => deleteRole(tx, auth, request, roleId))
    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Role not found" })
    }

    await auditLog(auth, request, 204)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "roles")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
