import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { gatewayPrincipalGroups, parseGroupsHeader, parsePrincipalHeader } from "#lib/server/gateway-roles.ts"
import { resolveCallerPrincipal } from "#lib/server/principal-subject.ts"
import { buildChatProviders } from "#lib/server/chat-provider-logic.ts"
import { logger } from "#lib/server/server-logger.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const principal = await resolveCallerPrincipal(tenantId, parsePrincipalHeader(params.userId))
    const groups = gatewayPrincipalGroups(principal, parseGroupsHeader(request.headers.get("x-user-groups")))
    logger.debug("chat-providers request", { tenantId, userId: params.userId, groups })
    const response = await buildChatProviders(tenantId, groups, principal.subjectId ?? undefined)
    return internalData("gateway.users.chatProviders", response)
  } catch (e) {
    logger.error("chat-providers failed", {
      userId: params.userId,
      error: e,
    })
    return handleError(e)
  }
}
