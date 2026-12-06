import { nowMs } from "@vindcom/admin-console-core/clock"
import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { devicePolicyReports } from "#lib/server/enrollment/device-policy-report-cache.ts"
import { devicePolicyTelemetry } from "#lib/server/enrollment/device-policy-telemetry.ts"
import { NO_STORE, rateLimitedResponse } from "#lib/server/enrollment/http.ts"
import { allowEnrollmentRequest } from "#lib/server/enrollment/rate-limits.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

function singleValued(params: URLSearchParams): boolean {
  const keys = [...params.keys()]
  return new Set(keys).size === keys.length
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    if (!(await allowEnrollmentRequest("device-policy-report", { subject: auth.userId, global: true }))) {
      return rateLimitedResponse()
    }
    if (!singleValued(url.searchParams)) throw validationError("", "Each query parameter may appear once")
    const query = parseInput(DevicePolicyTelemetry.Query, Object.fromEntries(url.searchParams))
    const now = new Date(nowMs())
    const report = await devicePolicyReports.get(auth.tenantId, query.window, now.getTime(), async () =>
      DevicePolicyTelemetry.Report.parse(await devicePolicyTelemetry(auth.tenantId, now, query.window)),
    )
    return Response.json({ data: report }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
