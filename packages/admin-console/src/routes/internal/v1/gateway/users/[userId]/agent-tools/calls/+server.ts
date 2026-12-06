import { nowMs } from "@vindcom/admin-console-core/clock"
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
import { resolvePrimaryDepartmentAt } from "#lib/server/department-utils.ts"
import { executeGatewayAgentTool } from "#lib/server/gateway-agent-tools/execute.ts"
import { executeSubagentTaskStreaming } from "#lib/server/gateway-agent-tools/subagent-task.ts"
import { taskEventStream, wantsEventStream } from "#lib/server/gateway-agent-tools/task-stream.ts"
import { gatewayToolByName } from "#lib/server/gateway-agent-tools/definitions.ts"
import { gatewayToolOffered } from "#lib/server/gateway-agent-tools/resolve.ts"
import { loadGatewayToolRules, resolveCallerPersona } from "#lib/server/gateway-agent-tools/caller-policy.ts"
import { policyPermitsCall } from "#lib/server/gateway-agent-tools/permissions.ts"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)
    const body = await parseBody(request, GatewayCatalogueApi.AgentToolCallRequest)

    const tenantId = await gatewayDeploymentTenantId()
    const user = await resolveGatewayUserId(tenantId, params.userId)

    if (body.tool !== "task" && !gatewayToolByName(body.tool)) {
      throw new ApiError(404, "tool not found")
    }

    const groups = parseGroupsHeader(request.headers.get("x-user-groups"))
    const actingRoleIds = parseActingRoleIdsHeader(request.headers.get("x-ellmgate-acting-role-ids"))
    const principalId = parsePrincipalHeader(params.userId)
    const matchedRoleIds = await resolveEffectiveRoleIds(tenantId, groups, actingRoleIds, principalId)
    const [caller, rules] = await Promise.all([
      resolveCallerPersona(tenantId, body.personaName),
      loadGatewayToolRules(tenantId, { roleIds: matchedRoleIds, userId: user.id }),
    ])
    if (!gatewayToolOffered(body.tool, caller, rules) || !policyPermitsCall(body.tool, body.arguments, rules)) {
      throw new ApiError(403, "tool not permitted for persona")
    }
    const department = await resolvePrimaryDepartmentAt(tenantId, user.id, new Date(nowMs()))
    const departmentIds = department ? [department.departmentId] : []

    const toolCtx = {
      tenantId,
      userDbId: user.id,
      roleIds: matchedRoleIds,
      departmentIds,
      callerPersonaName: caller.name,
      providerId: body.providerId ?? undefined,
      modelId: body.modelId ?? undefined,
    }

    if (body.tool === "task" && wantsEventStream(request)) {
      return taskEventStream((onChunk) => executeSubagentTaskStreaming(toolCtx, body.arguments, onChunk))
    }

    const output = await executeGatewayAgentTool(body.tool, body.arguments, toolCtx)

    return internalData("gateway.users.agentTools.call", { output })
  } catch (e) {
    return handleError(e)
  }
}
