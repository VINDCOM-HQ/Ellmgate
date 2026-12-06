import { GatewayUsageApi } from "@vindcom/platform-core/internal-api/gateway-usage"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { reserveGatewayBudget } from "#lib/server/gateway-budget-reservation.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { integrationKeyIdOf, reservationReply } from "#lib/server/reservation-reply.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const integrationAccessKeyId = integrationKeyIdOf(params.keyId)
    const idempotencyKey = readIdempotencyKey(request)
    const body = await parseBody(request, GatewayUsageApi.ReserveRequest)
    const tenantId = await gatewayDeploymentTenantId()
    const result = await reserveGatewayBudget({
      tenantId,
      integrationAccessKeyId,
      idempotencyKey,
      ...body,
    })
    return reservationReply("gateway.integrationKeys.budgetReserve", result)
  } catch (error) {
    return handleError(error)
  }
}
