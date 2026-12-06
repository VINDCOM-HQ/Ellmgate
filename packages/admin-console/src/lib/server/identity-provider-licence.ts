import { ApiError } from "#lib/server/api-utils.ts"
import { configuredDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import {
  featureAccessMessage,
  resolveFeatureAccess,
  type FeatureAccess,
} from "@vindcom/platform-core/schemas/license-access"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { logger } from "#lib/server/server-logger.ts"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"

export const IDENTITY_PROVIDER_FEATURE = "oidcSso" as const

async function identityProviderAccess(): Promise<FeatureAccess> {
  const tenant = await configuredDeploymentTenant()
  const license = await getEffectiveLicenseContext(tenant.id)
  return resolveFeatureAccess(license, IDENTITY_PROVIDER_FEATURE)
}

export async function requireIdentityProviderLicence(): Promise<void> {
  const message = featureAccessMessage(await identityProviderAccess())
  if (message) throw licenseFeatureRequired(message, IDENTITY_PROVIDER_FEATURE)
}

function isMissingDeploymentTenant(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503
}

export async function readIdentityProviderLicence(): Promise<boolean> {
  try {
    return (await identityProviderAccess()) === "available"
  } catch (error) {
    if (isMissingDeploymentTenant(error)) return false
    throw error
  }
}

export async function deploymentLicensesIdentityProvider(): Promise<boolean> {
  try {
    return (await identityProviderAccess()) === "available"
  } catch (error) {
    if (isMissingDeploymentTenant(error)) {
      logger.debug("no deployment tenant yet; single sign-on treated as unlicensed")
      return false
    }
    logger.warn("identity provider licence check failed; single sign-on treated as unlicensed", { error })
    return false
  }
}
