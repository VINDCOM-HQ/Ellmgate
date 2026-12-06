import { ApiError } from "./api-error"
import type { License } from "../schemas/license"

export const LICENSE_REQUIRED = "license_required"

export type LicenseFeatureDetails = { readonly requirement: "feature"; readonly feature: License.FeatureFlagKey }

export function licenseFeatureDetails(feature: License.FeatureFlagKey): LicenseFeatureDetails {
  return { requirement: "feature", feature }
}

export function licenseFeatureRequired(message: string, feature: License.FeatureFlagKey): ApiError {
  return new ApiError(403, message, LICENSE_REQUIRED, { details: licenseFeatureDetails(feature) })
}
