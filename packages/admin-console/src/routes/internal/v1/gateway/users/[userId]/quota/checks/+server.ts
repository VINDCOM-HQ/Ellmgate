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
import { evaluateQuota } from "#lib/server/gateway-quota.ts"
import { ACCOUNT_SUSPENDED_CODE, isSuspended } from "#lib/server/account-suspension.ts"
import { isEvaluationServicePrincipal } from "#lib/server/service-principal.ts"
import { requireEvaluations } from "#lib/server/enterprise/loaders/evaluations.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const user = await resolveGatewayUserId(tenantId, params.userId)
    await parseBody(request, GatewayUsageApi.QuotaCheckRequest)

    if (isSuspended(user)) {
      return internalData("gateway.quota.check", {
        allowed: false,
        remainingTokens: 0,
        code: ACCOUNT_SUSPENDED_CODE,
        limit: null,
      })
    }

    const servicePrincipal = isEvaluationServicePrincipal(user)
    if (servicePrincipal) {
      const evaluations = await requireEvaluations()
      const budget = await evaluations.budget.check(tenantId, user.id)
      if (budget.exhausted) {
        return internalData("gateway.quota.check", {
          allowed: false,
          remainingTokens: 0,
          code: budget.code,
          limit: null,
        })
      }
    }

    const groups = parseGroupsHeader(request.headers.get("x-user-groups"))
    const actingRoleIds = parseActingRoleIdsHeader(request.headers.get("x-ellmgate-acting-role-ids"))
    const principalId = parsePrincipalHeader(params.userId)
    const userRoleIds = servicePrincipal
      ? []
      : await resolveEffectiveRoleIds(tenantId, groups, actingRoleIds, principalId)

    const result = await evaluateQuota(tenantId, user.id, userRoleIds)

    return internalData("gateway.quota.check", {
      allowed: result.allowed,
      remainingTokens: result.remainingTokens ?? null,
      code: result.allowed ? null : "quota_exceeded",
      limit: result.limit
        ? { name: result.limit.name, kind: result.limit.kind, blockedUntil: result.limit.blockedUntil }
        : null,
    })
  } catch (e) {
    return handleError(e)
  }
}
