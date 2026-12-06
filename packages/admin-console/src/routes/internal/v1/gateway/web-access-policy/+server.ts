import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { resolveWebAccessPolicy } from "#lib/server/web-access-policy.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const policy = await resolveWebAccessPolicy(tenantId)

    return internalData("gateway.webAccessPolicy", policy)
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
