import { eq } from "drizzle-orm"
import { db } from "#db"
import { securityConfigTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, safeTableFallback } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { disabledGatewayDlpConfig } from "#lib/server/license-guard-pure.ts"
import { loadOptionalSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { createCanarySealer } from "#lib/server/enterprise/hosts/canary-sealer.ts"
import { GatewayPolicyApi } from "@vindcom/platform-core/internal-api/gateway-policy"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const policies = await loadOptionalSecurityPolicies()
    if (!policies) return internalData("gateway.dlpConfig", disabledGatewayDlpConfig())

    const ctx = await getEffectiveLicenseContext(tenantId)
    const rows = await db()
      .select()
      .from(securityConfigTable)
      .where(eq(securityConfigTable.tenantId, tenantId))
      .limit(1)
      .catch(safeTableFallback([]))

    const config = policies.gatewayDlpConfig({ features: ctx.features }, rows[0])
    const canary = GatewayPolicyApi.DlpConfig.shape.canaryTokens.parse(config.canaryTokens)
    if (!canary.enabled) return internalData("gateway.dlpConfig", config)
    const canaryTokens = await policies.gatewayCanaryTokens(tenantId, canary, createCanarySealer())
    return internalData("gateway.dlpConfig", { ...config, canaryTokens })
  } catch (e) {
    return handleError(e)
  }
}
