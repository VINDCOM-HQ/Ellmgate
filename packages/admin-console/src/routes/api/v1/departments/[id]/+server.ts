import { z } from "zod"
import { Department } from "@vindcom/platform-core/schemas/department"
import { requireAnyPermission, assertDepartmentInTenant } from "#lib/server/department-auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, parseInput, handleError } from "#lib/server/api-utils.ts"
import { getDepartmentById, updateDepartment } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"

const DepartmentId = z.string().uuid()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments", "view_all_usage", "view_department_usage"])
    const id = parseInput(DepartmentId, params.id)
    await assertDepartmentInTenant(auth.tenantId, id)
    const department = await getDepartmentById(auth.tenantId, id)
    return Response.json({ data: department })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    const id = parseInput(DepartmentId, params.id)
    await assertDepartmentInTenant(auth.tenantId, id)
    const body = await parseBody(request, Department.Update.strict())
    const previous = await getDepartmentById(auth.tenantId, id)
    const department = await updateDepartment(auth.tenantId, id, body)
    await recordConsoleChange(auth, request, 200, {
      resourceId: id,
      before: previous,
      after: department,
      details: { resource: "department", action: "update", departmentId: id },
    })
    return Response.json({ data: department })
  } catch (e) {
    return handleError(e)
  }
}
