import type { License } from "@vindcom/platform-core/schemas/license"
import { ApiError } from "#lib/server/api-utils.ts"
import { requireAuth } from "#lib/server/auth.ts"
import {
  rethrowAsEnterprisePageError,
  type EnterprisePageAccess,
  type EnterprisePageEvent,
} from "#lib/server/enterprise-page.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"

export async function requireEnterpriseUserPage(
  event: EnterprisePageEvent,
  feature: License.FeatureFlagKey,
  featureLabel?: string,
): Promise<EnterprisePageAccess> {
  try {
    const auth = await requireAuth(event.request)
    if (auth.delegation) throw new ApiError(401, "Authentication failed")
    await requireLicenseFeature(auth.tenantId, feature)
    return { access: "available" }
  } catch (cause) {
    return rethrowAsEnterprisePageError(cause, featureLabel)
  }
}
