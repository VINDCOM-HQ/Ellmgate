import type { RequestHandler } from "./$types"
import { issuesValidationError } from "@vindcom/platform-core/http/api-error"
import { internalData } from "#lib/server/internal-reply.ts"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveGatewayAgentTools } from "#lib/server/gateway-agent-tools/resolve.ts"
import { resolvePolicyCaller } from "#lib/server/gateway-agent-tools/caller-policy.ts"

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    requireGatewayService(request)
    const tenantId = await gatewayDeploymentTenantId()
    const query = GatewayCatalogueApi.AgentToolsQuery.safeParse(Object.fromEntries(url.searchParams))
    if (!query.success) throw issuesValidationError(query.error)

    const payload = await resolveGatewayAgentTools({
      tenantId,
      personaName: query.data.personaName,
      caller: await resolvePolicyCaller(request, tenantId, params.userId),
    })

    return internalData("gateway.users.agentTools", payload.tools)
  } catch (e) {
    return handleError(e)
  }
}
