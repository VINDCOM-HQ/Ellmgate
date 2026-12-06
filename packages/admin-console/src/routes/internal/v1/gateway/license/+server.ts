import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { loadInternalLicenseEntitlement } from "#lib/server/internal-license-entitlement.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const entitlement = await loadInternalLicenseEntitlement(tenantId)

    return internalData("gateway.license", {
      status: entitlement.status,
      enforced: entitlement.enforced,
      licensed: entitlement.licensed,
      tier: entitlement.tier,
      expiresAt: entitlement.expiresAt,
      entitlementToken: entitlement.entitlementToken,
      auditTrail: true,
    })
  } catch (e) {
    return handleError(e)
  }
}
