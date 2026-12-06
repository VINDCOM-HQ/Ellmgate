import { GatewayUsageApi } from "@vindcom/platform-core/internal-api/gateway-usage"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { settleGatewayBudget } from "#lib/server/gateway-budget-reservation.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { integrationKeyIdOf, settlementReply } from "#lib/server/reservation-reply.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const integrationAccessKeyId = integrationKeyIdOf(params.keyId)
    const body = await parseBody(request, GatewayUsageApi.SettleRequest)
    const tenantId = await gatewayDeploymentTenantId()
    const result = await settleGatewayBudget({
      tenantId,
      integrationAccessKeyId,
      reservationId: body.reservationId,
      actualInputTokens: body.inputTokens,
      actualOutputTokens: body.outputTokens,
    })
    return settlementReply("gateway.integrationKeys.budgetSettle", result)
  } catch (error) {
    return handleError(error)
  }
}
