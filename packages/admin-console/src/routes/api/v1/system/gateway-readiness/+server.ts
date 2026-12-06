import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { probeGatewayReady } from "#lib/server/gateway-ready.ts"
import type { GatewayReadinessReply } from "#lib/gateway-reachability.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    await requireRole(request, ["manage_platform", "view_configuration"])
    if (url.search !== "") throw validationError("", "This route takes no query parameters")
    const reply: GatewayReadinessReply = { data: { reachable: await probeGatewayReady() } }
    return Response.json(reply, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
