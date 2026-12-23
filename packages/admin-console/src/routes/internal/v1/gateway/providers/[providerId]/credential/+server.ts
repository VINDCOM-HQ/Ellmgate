import { db } from "#db"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { auditTrailTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, ApiError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { resolveTenantProviderCredential } from "#lib/server/gateway/provider-credential.ts"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { internalData, internalQuery } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import {
  SYSTEM_AUDIT_ACTOR_ID,
  SystemAuditSubject,
  systemAuditDetails,
} from "@vindcom/admin-console-core/system-audit-actor"

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const providerId = params.providerId
    if (!providerId || providerId.length > 128) {
      throw validationError("providerId", "Must be 1 to 128 characters")
    }

    const { modelId } = internalQuery("gateway.providers.credential", GatewayCatalogueApi.ProviderCredentialQuery, url)
    if (modelId !== undefined && providerId !== "ollama") {
      throw validationError("modelId", "Provide an Ollama model ID of 1 to 255 characters.")
    }

    const lookup = await resolveTenantProviderCredential(tenantId, providerId, modelId)

    if (!lookup.providerConfigured) {
      throw new ApiError(404, "provider not configured for tenant")
    }

    if (!lookup.credential) {
      throw new ApiError(404, "no shared credential for this provider")
    }

    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow({
          tenantId,
          actorId: SYSTEM_AUDIT_ACTOR_ID,
          action: "gateway.credential.access",
          resource: "llm_provider",
          details: systemAuditDetails(SystemAuditSubject.GATEWAY, { providerId }),
        }),
      )

    return internalData("gateway.providers.credential", lookup.credential)
  } catch (e) {
    return handleError(e)
  }
}
