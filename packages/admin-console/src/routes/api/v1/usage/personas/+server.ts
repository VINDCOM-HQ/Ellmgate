import { requireAnyPermission, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { PersonaUsage } from "#lib/server/persona-usage.ts"
import { USAGE_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, USAGE_VIEW_PERMISSIONS)
    const query = parseInput(PersonaUsage.Query, Object.fromEntries(url.searchParams))
    const departmentIds = await resolveAllowedDepartmentIds(auth)
    const report = await PersonaUsage.report({ tenantId: auth.tenantId, departmentIds }, query)
    return Response.json({ data: { ...report, currency: "USD" } }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
