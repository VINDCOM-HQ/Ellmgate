import { GatewayUsageApi } from "@vindcom/platform-core/internal-api/gateway-usage"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveGatewayUserId } from "#lib/server/gateway-user.ts"
import {
  parseGroupsHeader,
  parseActingRoleIdsHeader,
  parsePrincipalHeader,
  resolveEffectiveRoleIds,
} from "#lib/server/gateway-roles.ts"
import { isSuspended } from "#lib/server/account-suspension.ts"
import { reserveCallerBudget } from "#lib/server/gateway-budget-reservation.ts"
import { isEvaluationServicePrincipal } from "#lib/server/service-principal.ts"
import { readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { reservationReply } from "#lib/server/reservation-reply.ts"
import { requireEvaluations } from "#lib/server/enterprise/loaders/evaluations.ts"
import type { RequestHandler } from "./$types"

const ROUTE = "gateway.quota.reserve"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const tenantId = await gatewayDeploymentTenantId()
    const user = await resolveGatewayUserId(tenantId, params.userId)
    const idempotencyKey = readIdempotencyKey(request)
    const body = await parseBody(request, GatewayUsageApi.ReserveRequest)
    if (isSuspended(user)) return reservationReply(ROUTE, { allowed: false, reason: "account_suspended" })
    const servicePrincipal = isEvaluationServicePrincipal(user)
    const additionalCostLimits = servicePrincipal
      ? await (await requireEvaluations()).budget.reservationLimits(tenantId, user.id)
      : []
    const roleIds = servicePrincipal
      ? []
      : await resolveEffectiveRoleIds(
          tenantId,
          parseGroupsHeader(request.headers.get("x-user-groups")),
          parseActingRoleIdsHeader(request.headers.get("x-ellmgate-acting-role-ids")),
          parsePrincipalHeader(params.userId),
        )
    const result = await reserveCallerBudget({
      tenantId,
      userId: user.id,
      roleIds,
      additionalCostLimits,
      idempotencyKey,
      ...body,
    })
    return reservationReply(ROUTE, result)
  } catch (error) {
    return handleError(error)
  }
}
