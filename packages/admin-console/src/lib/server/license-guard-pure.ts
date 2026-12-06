import { License } from "@vindcom/platform-core/schemas/license"

export {
  disabledGatewayDlpConfig,
  disabledSecurityPolicies,
  type DisabledSecurityPolicies,
} from "@vindcom/platform-core/schemas/security-config-disabled"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { hasAdvancedModelOptions, keepStoredAdvancedModelOptions } from "#lib/model-option-editions.ts"

type LicenseFeatureContext = {
  features: License.Features
}

export function usesAdvancedModelConfig(params: {
  providerConfig: Record<string, unknown>
  pricing: unknown
  modelOptions: Record<string, unknown>
}): boolean {
  return hasAdvancedModelOptions(params.modelOptions)
}

export function modelOptionsToStore(
  ctx: LicenseFeatureContext,
  stored: Record<string, unknown>,
  submitted: Record<string, unknown>,
): Record<string, unknown> {
  if (License.hasFeature(ctx.features, "customModels")) return submitted
  return keepStoredAdvancedModelOptions(stored, submitted)
}

export function assertAdvancedModelConfigAllowed(
  ctx: LicenseFeatureContext,
  params: {
    providerConfig: Record<string, unknown>
    pricing: unknown
    modelOptions: Record<string, unknown>
  },
): void {
  if (usesAdvancedModelConfig(params) && !License.hasFeature(ctx.features, "customModels")) {
    throw licenseFeatureRequired("Advanced model configuration requires an Enterprise license.", "customModels")
  }
}
