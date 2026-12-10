import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { loadTargets } from "#lib/server/elevated-execution/targets.ts"
import { NO_STORE } from "#lib/server/elevated-execution/http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    return Response.json({ data: await loadTargets(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
