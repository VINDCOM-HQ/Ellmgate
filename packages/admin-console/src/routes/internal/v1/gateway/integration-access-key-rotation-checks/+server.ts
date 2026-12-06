import { GatewayIdentityApi } from "@vindcom/platform-core/internal-api/gateway-identity"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import {
  getIntegrationKeyRotationDueByCurrentHash,
  resolveConfiguredIntegrationTenantId,
} from "#lib/server/integration-access-key.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const { tokenHash } = await parseBody(request, GatewayIdentityApi.RotationDueRequest)
    const tenantId = await resolveConfiguredIntegrationTenantId()
    const rotation = await getIntegrationKeyRotationDueByCurrentHash({ tokenHash, tenantId })
    return internalData("gateway.integrationKeyRotationChecks.create", {
      due: rotation.due,
      dueAt: rotation.dueAt?.toISOString() ?? null,
    })
  } catch (e) {
    return handleError(e)
  }
}
