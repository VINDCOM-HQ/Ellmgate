import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { bundledPackBytes, servePack } from "#lib/server/web-category-pack-serve.ts"
import { deploymentThreatFeedPackBytes } from "#lib/server/web-threat-feeds/runtime.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    return await servePack(params.sha256, [bundledPackBytes, deploymentThreatFeedPackBytes])
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
