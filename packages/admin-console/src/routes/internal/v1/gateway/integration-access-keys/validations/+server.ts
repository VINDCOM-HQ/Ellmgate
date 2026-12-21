import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody, ApiError } from "#lib/server/api-utils.ts"
import {
  findIntegrationKeyByHash,
  integrationKeyTokenIsUsable,
  integrationKeyHasEnabledAssignedUser,
  integrationKeyAssignedPersonDisabled,
  integrationKeyRolesBelongToTenant,
  integrationKeyAllowedModelIdsAreValid,
  resolveConfiguredIntegrationTenantId,
  purgeExpiredRotationReceipt,
} from "#lib/server/integration-access-key.ts"
import { touchIntegrationAgentHeartbeat } from "#lib/server/integration-service-user.ts"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

function keyNotFound(): ApiError {
  return new ApiError(404, "No usable integration access key matches", "integration_key_not_found")
}

function assignedPersonDisabled(): ApiError {
  return new ApiError(403, "This user account is disabled", "user_disabled")
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const body = await parseBody(request, IntegrationAccessKey.ValidateRequest)

    const tenantId = await resolveConfiguredIntegrationTenantId()
    const tokenHash = body.tokenHash
    const row = await findIntegrationKeyByHash(tokenHash, tenantId)

    if (!row || !integrationKeyTokenIsUsable(row, tokenHash)) throw keyNotFound()

    if (
      !integrationKeyAllowedModelIdsAreValid(row) ||
      !(await integrationKeyHasEnabledAssignedUser(row)) ||
      !(await integrationKeyRolesBelongToTenant(row))
    ) {
      throw (await integrationKeyAssignedPersonDisabled(row)) ? assignedPersonDisabled() : keyNotFound()
    }

    await purgeExpiredRotationReceipt(row)

    if (row.agentRegistrationId) {
      await touchIntegrationAgentHeartbeat(row.agentRegistrationId)
    }

    const rules = IntegrationAccessKey.ClientExecutionRules.parse(row.clientExecutionRules)
    const payload: IntegrationAccessKey.ValidateResponse = {
      keyId: row.id,
      tenantId: row.tenantId,
      actingUserId: row.actingUserId,
      agentRegistrationId: row.agentRegistrationId,
      roleIds: row.roleIds,
      label: row.label,
      allowedModelIds: row.allowedModelIds ?? [],
      rateLimitRpm: row.rateLimitRpm,
      ipAllowlist: row.ipAllowlist ?? [],
      mcpServerNames: row.mcpServerNames ?? [],
      ...(rules.length === 0 ? {} : { clientExecutionRules: rules }),
      allowClientDeclaredTools: row.allowClientDeclaredTools ?? false,
      plantCanaryTokens: row.plantCanaryTokens ?? true,
    }

    return internalData("gateway.integrationKeys.validate", payload)
  } catch (e) {
    return handleError(e)
  }
}
