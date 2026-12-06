import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse } from "#lib/server/paginate.ts"
import { adoptionDevicePage } from "#lib/server/enrollment/adoption-report.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const query = parseInput(EnrollmentAdoption.DeviceQuery, Object.fromEntries(url.searchParams))
    const page = await adoptionDevicePage(auth.tenantId, query)
    return pageResponse(EnrollmentAdoption.DevicePage.parse(page), NO_STORE)
  } catch (e) {
    return handleError(e)
  }
}
