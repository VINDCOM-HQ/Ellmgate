import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { adoptionReport } from "#lib/server/enrollment/adoption-report.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    if (url.searchParams.size > 0) throw validationError("", "This endpoint takes no query parameters")
    const report = await adoptionReport(auth.tenantId, new Date(nowMs()))
    return Response.json({ data: EnrollmentAdoption.Report.parse(report) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
