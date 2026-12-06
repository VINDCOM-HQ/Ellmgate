import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { loadGatewayContextPolicy } from "#lib/server/memory-config-store.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const policy = await loadGatewayContextPolicy(tenantId)

    return internalData("gateway.contextPolicy", policy)
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
