import type { License } from "@vindcom/platform-core/schemas/license"
import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
import { ApiError } from "#lib/server/api-utils.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { rethrowAsEnterprisePageError } from "#lib/server/enterprise-page-refusal.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"

export { refuseEnterpriseFeature, rethrowAsEnterprisePageError } from "#lib/server/enterprise-page-refusal.ts"

export type EnterprisePageEvent = { readonly request: Request }

export type EnterprisePageAccess = { readonly access: FeatureAccess }

export async function requireEnterprisePage(
  event: EnterprisePageEvent,
  feature: License.FeatureFlagKey,
  permissions: readonly string[],
  featureLabel?: string,
): Promise<EnterprisePageAccess> {
  try {
    const auth = await requireAnyPermission(event.request, permissions)
    if (auth.delegation) throw new ApiError(401, "Authentication failed")
    await requireLicenseFeature(auth.tenantId, feature)
    return { access: "available" }
  } catch (cause) {
    return rethrowAsEnterprisePageError(cause, featureLabel)
  }
}
