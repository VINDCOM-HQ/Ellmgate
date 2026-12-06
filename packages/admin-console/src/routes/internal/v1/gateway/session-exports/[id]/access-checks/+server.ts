import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { authorizeGatewayExport } from "#lib/server/session-export/gateway.ts"
import { errorResponse } from "#lib/server/session-export/http.ts"
import { readJsonBody } from "#lib/server/session-export/json-body.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const decision = await authorizeGatewayExport(request, params.id, await readJsonBody(request))
    return internalData("gateway.sessionExports.accessCheck", decision)
  } catch (e) {
    return errorResponse(e)
  }
}
