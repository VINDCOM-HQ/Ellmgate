import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { listGatewayPersonas } from "#lib/server/gateway-personas.ts"
import { internalData, internalQuery } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    requireGatewayService(request)
    const query = internalQuery("gateway.personas.list", GatewayCatalogueApi.PersonasQuery, url)
    const tenantId = await gatewayDeploymentTenantId()
    return internalData("gateway.personas.list", await listGatewayPersonas(tenantId, query))
  } catch (e) {
    return handleError(e)
  }
}
