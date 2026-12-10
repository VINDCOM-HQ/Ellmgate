import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { Department } from "@vindcom/platform-core/schemas/department"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { z } from "zod"
import { parseBody, parseInput, handleError, ApiError } from "#lib/server/api-utils.ts"
import { assignPrimaryDepartment, listUserMemberships } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"

const UserId = z.string().uuid()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments", "view_all_usage", "view_department_usage"])
    const userId = parseInput(UserId, params.id)
    const [user] = await db()
      .select({ id: userTable.id })
      .from(userTable)
      .where(and(eq(userTable.id, userId), eq(userTable.tenantId, auth.tenantId)))
      .limit(1)
    if (!user) throw new ApiError(404, "User not found")

    const memberships = await listUserMemberships(auth.tenantId, userId)
    return Response.json({ data: memberships }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    const userId = parseInput(UserId, params.id)
    const body = await parseBody(request, Department.AssignPrimary)
    const membership = await assignPrimaryDepartment({
      tenantId: auth.tenantId,
      userId,
      departmentId: body.departmentId,
      effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : new Date(nowMs()),
      source: body.source,
    })
    await recordConsoleChange(auth, request, 200, {
      before: null,
      after: membership,
      details: {
        resource: "department_membership",
        action: "assign_primary",
        userId,
        departmentId: body.departmentId,
      },
    })
    return Response.json({ data: membership })
  } catch (e) {
    return handleError(e)
  }
}
