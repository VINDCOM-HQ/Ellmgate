import { requireAnyPermission, assertDepartmentInTenant } from "#lib/server/department-auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { z } from "zod"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { archiveDepartment } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"

const DepartmentId = z.string().uuid()

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    const departmentId = parseInput(DepartmentId, params.id)
    await assertDepartmentInTenant(auth.tenantId, departmentId)
    const department = await archiveDepartment(auth.tenantId, departmentId)
    await auditLog(auth, request, 200, {
      forceLog: true,
      details: { resource: "department", action: "archive", departmentId },
    })
    return Response.json({ data: department })
  } catch (e) {
    return handleError(e)
  }
}
