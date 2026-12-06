import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse } from "#lib/server/paginate.ts"
import { adoptionUserPage } from "#lib/server/enrollment/adoption-report.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const query = parseInput(EnrollmentAdoption.UserQuery, Object.fromEntries(url.searchParams))
    const page = await adoptionUserPage(auth.tenantId, query, new Date(nowMs()))
    return pageResponse(EnrollmentAdoption.UserPage.parse(page), NO_STORE)
  } catch (e) {
    return handleError(e)
  }
}
