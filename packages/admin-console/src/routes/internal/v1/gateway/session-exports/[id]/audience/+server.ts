import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { readGatewayAudience, updateGatewayAudience } from "#lib/server/session-export/gateway-audience.ts"
import { errorResponse } from "#lib/server/session-export/http.ts"
import { readJsonBody } from "#lib/server/session-export/json-body.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    return internalData("gateway.sessionExports.audience.get", await readGatewayAudience(request, params.id))
  } catch (e) {
    return errorResponse(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const view = await updateGatewayAudience(request, params.id, await readJsonBody(request))
    return internalData("gateway.sessionExports.audience.update", view)
  } catch (e) {
    return errorResponse(e)
  }
}
