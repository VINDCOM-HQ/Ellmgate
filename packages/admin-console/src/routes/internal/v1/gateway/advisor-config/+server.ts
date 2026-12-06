import { eq } from "drizzle-orm"
import { db } from "#db"
import { advisorConfigTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, safeTableFallback } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { internalData } from "#lib/server/internal-reply.ts"
import { applyRoleOverrides, loadCallerRolePermissions } from "#lib/server/advisor-role-overrides.ts"
import type { RequestHandler } from "./$types"

type AdvisorRow = typeof advisorConfigTable.$inferSelect

function toManagedShape(row: AdvisorRow): AdvisorConfig.Managed {
  return AdvisorConfig.toManaged({
    id: row.id,
    tenantId: row.tenantId,
    enabled: row.enabled,
    sensitivity: row.sensitivity as AdvisorConfig.Sensitivity,
    checkCategories: row.checkCategories as AdvisorConfig.CheckCategory[],
    safeCommandCategories: row.safeCommandCategories as AdvisorConfig.SafeCommandCategory[],
    model: row.model,
    maxTokens: row.maxTokens,
    highRiskTools: AdvisorConfig.parseStoredHighRiskTools(row.highRiskTools),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  })
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const ctx = await getEffectiveLicenseContext(tenantId)
    if (!hasLicenseFeature(ctx, "advisor")) {
      return internalData("gateway.advisorConfig", {
        enabled: false,
        sensitivity: "balanced",
        checkCategories: [],
        safeCommandCategories: [],
        model: null,
        maxTokens: 200,
        highRiskTools: [],
      })
    }

    const rows = await db()
      .select()
      .from(advisorConfigTable)
      .where(eq(advisorConfigTable.tenantId, tenantId))
      .limit(1)
      .catch(safeTableFallback([]))

    const row = rows[0]
    const base: AdvisorConfig.Managed = row
      ? toManagedShape(row)
      : {
          enabled: AdvisorConfig.DEFAULTS.enabled,
          sensitivity: AdvisorConfig.DEFAULTS.sensitivity,
          checkCategories: AdvisorConfig.DEFAULTS.checkCategories,
          safeCommandCategories: AdvisorConfig.DEFAULTS.safeCommandCategories,
          model: AdvisorConfig.DEFAULTS.model,
          maxTokens: AdvisorConfig.DEFAULTS.maxTokens,
          highRiskTools: AdvisorConfig.DEFAULTS.highRiskTools,
        }
    const rolePermissions = await loadCallerRolePermissions(tenantId, request.headers)
    return internalData("gateway.advisorConfig", applyRoleOverrides(base, rolePermissions))
  } catch (e) {
    return handleError(e)
  }
}
