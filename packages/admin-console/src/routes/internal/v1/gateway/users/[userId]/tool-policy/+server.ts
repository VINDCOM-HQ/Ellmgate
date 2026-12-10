import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { internalData } from "#lib/server/internal-reply.ts"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolvePolicyCaller } from "#lib/server/gateway-agent-tools/caller-policy.ts"
import { gatewayToolPolicy } from "#lib/server/caller-tool-policy.ts"
import { loadCallerPolicy } from "#lib/server/caller-tool-policy-load.ts"

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    requireGatewayService(request)
    if ([...url.searchParams.keys()].length > 0) throw validationError("query", "This route takes no query parameters")
    const tenantId = await gatewayDeploymentTenantId()
    const caller = await resolvePolicyCaller(request, tenantId, params.userId)
    const policy = gatewayToolPolicy(await loadCallerPolicy(tenantId, caller))
    return internalData("gateway.users.toolPolicy", policy)
  } catch (e) {
    return handleError(e)
  }
}
