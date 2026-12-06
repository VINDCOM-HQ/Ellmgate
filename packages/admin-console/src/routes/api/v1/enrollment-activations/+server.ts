import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { listActivationPage } from "#lib/server/enrollment/activation-read.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const query = parseInput(EnrollmentToken.ActivationQuery, Object.fromEntries(url.searchParams))
    const page = await listActivationPage(auth.tenantId, query)
    return Response.json({ data: page.items, nextCursor: page.nextCursor }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
