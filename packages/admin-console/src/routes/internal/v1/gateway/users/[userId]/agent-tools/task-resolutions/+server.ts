import type { RequestHandler } from "./$types"
import { internalData } from "#lib/server/internal-reply.ts"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody, ApiError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveGatewayUserId } from "#lib/server/gateway-user.ts"
import {
  parseGroupsHeader,
  parseActingRoleIdsHeader,
  parsePrincipalHeader,
  resolveEffectiveRoleIds,
} from "#lib/server/gateway-roles.ts"
import { resolveSubagentTaskPlan } from "#lib/server/gateway-agent-tools/subagent-task.ts"
import { gatewayToolOffered } from "#lib/server/gateway-agent-tools/resolve.ts"
import { loadGatewayToolRules, resolveCallerPersona } from "#lib/server/gateway-agent-tools/caller-policy.ts"
import { policyPermitsCall } from "#lib/server/gateway-agent-tools/permissions.ts"

const TASK_TOOL = "task"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const body = await parseBody(request, GatewayCatalogueApi.AgentTaskResolutionRequest)

    const tenantId = await gatewayDeploymentTenantId()
    const user = await resolveGatewayUserId(tenantId, params.userId)

    const groups = parseGroupsHeader(request.headers.get("x-user-groups"))
    const actingRoleIds = parseActingRoleIdsHeader(request.headers.get("x-ellmgate-acting-role-ids"))
    const principalId = parsePrincipalHeader(params.userId)
    const roleIds = await resolveEffectiveRoleIds(tenantId, groups, actingRoleIds, principalId)
    const [caller, rules] = await Promise.all([
      resolveCallerPersona(tenantId, body.personaName),
      loadGatewayToolRules(tenantId, { roleIds, userId: user.id }),
    ])
    if (!gatewayToolOffered(TASK_TOOL, caller, rules) || !policyPermitsCall(TASK_TOOL, body.arguments, rules)) {
      throw new ApiError(403, "tool not permitted for persona")
    }

    const plan = await resolveSubagentTaskPlan(
      {
        tenantId,
        roleIds,
        callerPersonaName: caller.name,
        providerId: body.providerId,
        modelId: body.modelId,
      },
      body.arguments,
    )

    return internalData("gateway.users.agentTools.taskResolution", plan)
  } catch (e) {
    return handleError(e)
  }
}
