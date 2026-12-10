import { requireAnyPermission, assertDepartmentInTenant } from "#lib/server/department-auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { z } from "zod"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { archiveDepartment, getDepartmentById } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"

const DepartmentId = z.string().uuid()

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    const departmentId = parseInput(DepartmentId, params.id)
    await assertDepartmentInTenant(auth.tenantId, departmentId)
    const previous = await getDepartmentById(auth.tenantId, departmentId)
    const department = await archiveDepartment(auth.tenantId, departmentId)
    await recordConsoleChange(auth, request, 200, {
      resource: "departments",
      resourceId: departmentId,
      before: previous,
      after: department,
      fields: ["status"],
      details: { resource: "department", action: "archive", departmentId },
    })
    return Response.json({ data: department })
  } catch (e) {
    return handleError(e)
  }
}
