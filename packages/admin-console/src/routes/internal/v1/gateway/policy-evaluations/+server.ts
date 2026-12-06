import { GatewayPolicyApi } from "@vindcom/platform-core/internal-api/gateway-policy"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { policyTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  CONTENT_FILTER_PROMPT_MAX_LENGTH,
  evaluateContentFilters,
  type SkippedContentFilterRule,
} from "#lib/server/content-filter-rules.ts"
import {
  parseGroupsHeader,
  parseActingRoleIdsHeader,
  parsePrincipalHeader,
  resolveEffectiveRoleIds,
  withActingPersonRoles,
} from "#lib/server/gateway-roles.ts"
import { unionOfRoleSets } from "#lib/server/caller-role-sets.ts"
import { policyAppliesTo, type PolicyCaller, type ScopedPolicyRow } from "#lib/server/policy-scope.ts"
import { anyPolicyTargetsUsers, enabledTenantUserId } from "#lib/server/policy-caller.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

function filterApplicablePolicies<T extends ScopedPolicyRow>(policies: readonly T[], caller: PolicyCaller): T[] {
  return policies
    .filter((policy) => policyAppliesTo(policy, caller))
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
}

function warnSkippedRule(rule: SkippedContentFilterRule): void {
  logger.warn("content-filter rule skipped: pattern cannot be compiled", {
    policyId: rule.policyId,
    ruleIndex: rule.ruleIndex,
  })
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const body = await parseBody(request, GatewayPolicyApi.PolicyEvaluateRequest)

    const groups = parseGroupsHeader(request.headers.get("x-user-groups"))
    const actingRoleIds = parseActingRoleIdsHeader(request.headers.get("x-ellmgate-acting-role-ids"))
    const principalId = parsePrincipalHeader(request.headers.get("x-user-subject"))
    const effectiveRoleIds = await resolveEffectiveRoleIds(tenantId, groups, actingRoleIds, principalId)
    const roleIds = unionOfRoleSets(await withActingPersonRoles(tenantId, effectiveRoleIds, actingRoleIds, principalId))

    const policies = await db()
      .select({
        id: policyTable.id,
        type: policyTable.type,
        rules: policyTable.rules,
        roleIds: policyTable.roleIds,
        userIds: policyTable.userIds,
        priority: policyTable.priority,
        enabled: policyTable.enabled,
      })
      .from(policyTable)
      .where(and(eq(policyTable.tenantId, tenantId), eq(policyTable.enabled, true)))

    const userId = anyPolicyTargetsUsers(policies) ? await enabledTenantUserId(tenantId, principalId) : null
    const applicable = filterApplicablePolicies(policies, { roleIds, userId })
    const denied = evaluateContentFilters(applicable, body.prompt, warnSkippedRule)

    return internalData("gateway.policy.evaluate", denied ?? { allow: true })
  } catch (e) {
    return handleError(e)
  }
}
