import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { loadTenantSystemInstructionsForGateway } from "#lib/server/managed-instructions.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const payload = await loadTenantSystemInstructionsForGateway(tenantId)

    return internalData("gateway.instructions", payload)
  } catch (e) {
    return handleError(e)
  }
}
