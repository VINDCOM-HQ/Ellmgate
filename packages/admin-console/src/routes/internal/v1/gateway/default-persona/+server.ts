import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, ApiError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveDefaultPersona } from "#lib/server/default-persona.ts"
import { toGatewayPersona } from "#lib/server/gateway-personas.ts"
import { internalData, internalQuery } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    requireGatewayService(request)
    const { app } = internalQuery("gateway.defaultPersona", GatewayCatalogueApi.DefaultPersonaQuery, url)
    const tenantId = await gatewayDeploymentTenantId()
    const persona = await resolveDefaultPersona(tenantId, app === "organisation" ? undefined : app)
    if (!persona) throw new ApiError(404, "persona not found", "not_found")
    return internalData("gateway.defaultPersona", toGatewayPersona(persona))
  } catch (e) {
    return handleError(e)
  }
}
