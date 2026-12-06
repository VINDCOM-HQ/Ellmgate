import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { configuredDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const tenant = await configuredDeploymentTenant()
    return internalData("gateway.deployment", { tenantId: tenant.id })
  } catch (error) {
    return handleError(error)
  }
}
