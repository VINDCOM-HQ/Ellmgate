import { GatewayIdentityApi } from "@vindcom/platform-core/internal-api/gateway-identity"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { loadHiveMindConsoleServer } from "#lib/server/enterprise-loader.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const body = await parseBody(request, GatewayIdentityApi.SubjectIdentityRequest)
    const hiveMind = await loadHiveMindConsoleServer()
    const resolution = await hiveMind.resolveCanonicalSubjectId({
      tenantId,
      externalSubjectId: body.externalSubjectId,
    })

    if (!resolution.ok) {
      throw new ApiError(
        404,
        "The subject identity could not be resolved",
        GatewayIdentityApi.SUBJECT_IDENTITY_UNRESOLVED,
      )
    }

    return internalData("gateway.subjectIdentity.resolve", {
      subjectId: resolution.subjectId,
      matchedOn: resolution.matchedOn,
      enabled: resolution.enabled,
    })
  } catch (e) {
    return handleError(e)
  }
}
