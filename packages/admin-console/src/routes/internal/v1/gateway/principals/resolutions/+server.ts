import { GatewayIdentityApi } from "@vindcom/platform-core/internal-api/gateway-identity"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { assertDeploymentTenant, resolveDeploymentTenantFromDirectory } from "#lib/server/gateway-tenant.ts"
import { isLocalIssuer, resolvePrincipalForGateway, type LocalIssuerConfig } from "#lib/server/gateway-principal.ts"
import { auditLog } from "#lib/server/audit.ts"
import { env } from "#runtime-env"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const SUBJECT_PATTERN = /^[^\s\u0000-\u001f\u007f]+$/

async function deploymentTenantFor(issuer: string, tenantClaim: string, config: LocalIssuerConfig): Promise<string> {
  return isLocalIssuer(issuer, config)
    ? assertDeploymentTenant(tenantClaim)
    : resolveDeploymentTenantFromDirectory(tenantClaim)
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const body = await parseBody(request, GatewayIdentityApi.PrincipalResolveRequest)
    const issuerConfig = { localIssuer: env().ADMIN_CONSOLE_URL }
    const tenantId = await deploymentTenantFor(body.issuer, body.tenantDirectoryId, issuerConfig)

    const resolved = await resolvePrincipalForGateway(
      {
        issuer: body.issuer,
        tenantId,
        subject: body.subject,
        email: body.email,
        displayName: body.displayName,
        groups: body.groups,
        allowJitProvisioning: true,
      },
      issuerConfig,
    )

    if (resolved.provisioned) {
      await auditLog(
        {
          tenantId: resolved.tenantId,
          userId: resolved.userId,
          subjectSpace: CONSOLE_SUBJECT_SPACE,
          email: body.email ?? "",
          roles: [],
          session: null,
        },
        request,
        200,
        { forceLog: true, details: { provisioned: true, lookup: resolved.lookup } },
      )
    }

    return internalData("gateway.principals.resolve", {
      tenantId: resolved.tenantId,
      userId: resolved.userId,
      enabled: resolved.enabled,
    })
  } catch (e) {
    return handleError(e)
  }
}
