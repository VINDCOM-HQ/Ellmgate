import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { listElevatedReports, listRecentRefusals } from "#lib/server/elevated-execution/reports.ts"
import { NO_STORE } from "#lib/server/elevated-execution/http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const [devices, refusals] = await Promise.all([
      listElevatedReports(auth.tenantId),
      listRecentRefusals(auth.tenantId),
    ])
    return Response.json({ data: { devices, refusals } }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
