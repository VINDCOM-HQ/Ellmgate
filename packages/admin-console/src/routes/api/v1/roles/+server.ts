import { friendlyRoleError } from "#lib/role-form.ts"
import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { requireRole, type AuthContext } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { ROLE_DIRECTORY_PERMISSIONS, ROLE_WRITE_PERMISSIONS } from "#lib/access-permissions.ts"
import { RoleChangeAuthority } from "#lib/server/role-change-authority.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { validateRoleApplicability } from "#lib/server/role-applicability-validation.ts"
import { requireLicenceForRoleGroups } from "#lib/server/role-group-licence.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import {
  applyAssignmentPlan,
  countActiveAssigneesByRole,
  planSubjectAssignments,
  resolveAssignableSubjects,
} from "#lib/server/role-subject-assignment-admin.ts"
import {
  assertAssigneesMatchApplicability,
  assertDepartmentScopeInTenant,
  assertScopeFitsFlags,
  composeRolePermissions,
  isUniqueViolation,
  roleWriteFields,
} from "#lib/server/role-write.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"
import { ConsoleAccessHolders } from "#lib/server/console-access-holders.ts"

const createRoleSchema = z
  .object({
    name: roleWriteFields.name,
    idpGroupIds: roleWriteFields.idpGroupIds.default([]),
    permissions: roleWriteFields.permissions.default({}),
    effortPolicy: roleWriteFields.effortPolicy.optional(),
    departmentScopeId: roleWriteFields.departmentScopeId.optional(),
    advisorPolicy: roleWriteFields.advisorPolicy.optional(),
    applicability: roleWriteFields.applicability.default("explicit_subjects"),
    assignedUserIds: roleWriteFields.assignedUserIds.optional(),
  })
  .strict()

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAnyPermission(request, ROLE_DIRECTORY_PERMISSIONS)
    const [roles, assigneeCounts] = await Promise.all([
      db().select().from(roleTable).where(eq(roleTable.tenantId, auth.tenantId)),
      countActiveAssigneesByRole(auth.tenantId),
    ])
    return Response.json(
      { data: roles.map((role) => ({ ...role, assignedUserCount: assigneeCounts.get(role.id) ?? 0 })) },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}

type CreateRole = z.infer<typeof createRoleSchema>

async function createRole(tx: ConsoleAccessHolders.Transaction, auth: AuthContext, request: Request, body: CreateRole) {
  const permissions = composeRolePermissions(body.permissions, {
    effortPolicy: body.effortPolicy ?? null,
    departmentScopeId: body.departmentScopeId ?? null,
    advisorPolicy: body.advisorPolicy ?? null,
  })
  await RoleChangeAuthority.enforce(
    auth,
    request,
    {
      before: null,
      after: permissions,
      system: false,
      renamed: false,
      permissionsChanged: false,
      membershipChanged: false,
    },
    undefined,
  )
  assertAssigneesMatchApplicability(body.applicability, body.assignedUserIds)
  assertScopeFitsFlags(permissions)
  await assertDepartmentScopeInTenant(auth.tenantId, body.departmentScopeId)

  const subjects = await resolveAssignableSubjects(tx, auth.tenantId, body.assignedUserIds ?? [])
  const subjectIds = subjects.map((subject) => subject.subjectId)

  const validation = validateRoleApplicability({
    applicability: body.applicability,
    idpGroupIds: body.idpGroupIds,
    assignedSubjectIds: subjectIds,
    permissions: body.permissions,
    isSystem: false,
    name: body.name,
  })
  if (!validation.ok) {
    throw new ApiError(400, friendlyRoleError(validation.reasonCode), validation.reasonCode)
  }
  await requireLicenceForRoleGroups({
    stored: null,
    applicability: body.applicability,
    groupIds: body.idpGroupIds,
    reservedBindingAllowed: false,
  })

  const [created] = await tx
    .insert(roleTable)
    .values({
      tenantId: auth.tenantId,
      name: body.name,
      idpGroupIds: body.idpGroupIds,
      permissions,
      applicability: validation.applicability,
      isSystem: false,
    })
    .returning()
  if (!created) throw new ApiError(500, "Role was not created")
  if (subjectIds.length > 0) {
    await applyAssignmentPlan(tx, {
      tenantId: auth.tenantId,
      roleId: created.id,
      plan: planSubjectAssignments([], subjectIds),
      assignedBy: auth.userId,
    })
  }
  return { role: created, subjects }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ROLE_WRITE_PERMISSIONS)
    const body = await parseBody(request, createRoleSchema)
    return await createdOnce("roles", request, auth, body, async () => {
      const { role, subjects } = await ConsoleAccessHolders.serialise(auth.tenantId, (tx) =>
        createRole(tx, auth, request, body),
      ).catch((error: unknown) => {
        if (isUniqueViolation(error)) throw new ApiError(409, friendlyRoleError("role_name_taken"), "role_name_taken")
        throw error
      })

      await recordConsoleChange(auth, request, 201, {
        resourceId: role.id,
        before: null,
        after: role,
        fields: subjects.length > 0 ? ["assignedUserIds"] : [],
        details: {
          applicability: role.applicability,
          permissionFlags: Object.keys(body.permissions).filter((flag) => body.permissions[flag] === true),
          departmentScopeId: body.departmentScopeId ?? null,
          assignedUserIds: subjects.map((subject) => subject.userId),
        },
      })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "roles")
      return createdResponse(request, role.id, { data: { ...role, assignedUserCount: subjects.length } })
    })
  } catch (e) {
    return handleError(e)
  }
}
