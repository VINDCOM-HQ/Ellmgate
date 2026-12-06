import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { internalNoContent } from "#lib/server/internal-reply.ts"
import { deleteGatewayExport } from "#lib/server/session-export/gateway.ts"
import { errorResponse } from "#lib/server/session-export/http.ts"
import type { RequestHandler } from "./$types"

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    await deleteGatewayExport(request, params.id)
    return internalNoContent("gateway.sessionExports.delete")
  } catch (e) {
    return errorResponse(e)
  }
}
