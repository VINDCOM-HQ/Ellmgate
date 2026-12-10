import { Department } from "@vindcom/platform-core/schemas/department"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { ROLE_WRITE_PERMISSIONS } from "#lib/access-permissions.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { createDepartment, listDepartments } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, [
      "manage_departments",
      "view_all_usage",
      "view_department_usage",
      ...ROLE_WRITE_PERMISSIONS,
    ])
    const includeArchived = url.searchParams.get("includeArchived") === "true"
    const departments = await listDepartments(auth.tenantId, includeArchived)
    return Response.json({ data: departments })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    const body = await parseBody(request, Department.Create.strict())
    return await createdOnce("departments", request, auth, body, async () => {
      const department = await createDepartment(auth.tenantId, body)
      await recordConsoleChange(auth, request, 201, {
        resourceId: department.id,
        before: null,
        after: department,
        details: { resource: "department", action: "create", departmentId: department.id },
      })
      return createdResponse(request, department.id, { data: department })
    })
  } catch (e) {
    return handleError(e)
  }
}
