import { GatewayUsageApi } from "@vindcom/platform-core/internal-api/gateway-usage"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveGatewayUserId } from "#lib/server/gateway-user.ts"
import { settleCallerBudget } from "#lib/server/gateway-budget-reservation.ts"
import { settlementReply } from "#lib/server/reservation-reply.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const tenantId = await gatewayDeploymentTenantId()
    const user = await resolveGatewayUserId(tenantId, params.userId)
    const body = await parseBody(request, GatewayUsageApi.SettleRequest)
    const result = await settleCallerBudget({
      tenantId,
      userId: user.id,
      reservationId: body.reservationId,
      actualInputTokens: body.inputTokens,
      actualOutputTokens: body.outputTokens,
    })
    return settlementReply("gateway.quota.settle", result)
  } catch (error) {
    return handleError(error)
  }
}
