import { z } from "zod"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { readBoundedJson } from "#lib/server/bounded-json.ts"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { storeObservedClientTools } from "#lib/server/integration-observed-client-tools.ts"
import { internalNoContent } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

const MAX_BODY_BYTES = 4_608

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const keyId = parseInput(z.uuid(), params.keyId)
    const { toolNames } = await readBoundedJson(
      request,
      GatewayCatalogueApi.IntegrationClientToolObservation,
      MAX_BODY_BYTES,
    )
    await storeObservedClientTools(await gatewayDeploymentTenantId(), keyId, toolNames)
    return internalNoContent("gateway.integrationKeys.observedClientTools")
  } catch (error) {
    return handleError(error)
  }
}
