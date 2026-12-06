import type { License } from "@vindcom/platform-core/schemas/license"
import { configuredDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { getEffectiveLicenseContext, hasLicenseFeature, requireLicenseFeature } from "#lib/server/license-features.ts"

export async function requireEvaluationsLicense(tenantId: string): Promise<void> {
  await requireLicenseFeature(tenantId, "evaluations")
}

export async function requireDeploymentLicenseFeature(feature: License.FeatureFlagKey): Promise<string> {
  const tenant = await configuredDeploymentTenant()
  await requireLicenseFeature(tenant.id, feature)
  return tenant.id
}

export async function tenantHasLicenseFeature(tenantId: string, feature: License.FeatureFlagKey): Promise<boolean> {
  const license = await getEffectiveLicenseContext(tenantId)
  return hasLicenseFeature(license, feature)
}
