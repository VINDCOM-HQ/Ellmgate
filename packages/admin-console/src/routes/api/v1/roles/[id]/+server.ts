import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { roleTable } from "#schema"
import { requireRole, type AuthContext } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { ROLE_DIRECTORY_PERMISSIONS, ROLE_WRITE_PERMISSIONS } from "#lib/access-permissions.ts"
import { RoleChangeAuthority } from "#lib/server/role-change-authority.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { ConsoleAccessHolders } from "#lib/server/console-access-holders.ts"
import { db } from "#db"
import { loadRole, patchRole, renameConflict, updateRoleSchema, type RoleRow, type Tx } from "#lib/server/role-patch.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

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

    const added = plan ? plan.insert.length + plan.reactivate.length : 0
    const revoked = plan ? plan.revoke.length : 0
    await recordConsoleChange(auth, request, 200, {
      resourceId: current.id,
      before: current,
      after: updated,
      fields: added + revoked > 0 ? ["assignedUserIds"] : [],
      details: {
        applicability: updated.applicability,
        ...(plan && subjects
          ? { assignments: { assignedUserIds: subjects.map((subject) => subject.userId), added, revoked } }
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

    await recordConsoleChange(auth, request, 204, { resourceId: deleted.id, before: deleted, after: null })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "roles")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
