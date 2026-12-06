import { getEffectiveLicenseState, type EffectiveLicense } from "#lib/server/license-enforcement.ts"
import { forgetEntitlementToken, getEntitlementTokenForGateway } from "#lib/server/entitlement-token-cache.ts"
import type { SignedEntitlementToken } from "#lib/server/entitlement-token.ts"

export type InternalLicenseEntitlement = {
  status: string
  enforced: boolean
  licensed: boolean
  tier: string
  expiresAt: string | null
  entitlementToken: SignedEntitlementToken | null
}

async function entitlementTokenFor(
  tenantId: string,
  license: EffectiveLicense,
  revision: string,
): Promise<SignedEntitlementToken | null> {
  if (!license.licensed) {
    forgetEntitlementToken(tenantId)
    return null
  }
  return getEntitlementTokenForGateway(tenantId, revision)
}

export async function loadInternalLicenseEntitlement(tenantId: string): Promise<InternalLicenseEntitlement> {
  const { license, revision } = await getEffectiveLicenseState(tenantId)
  const entitlementToken = await entitlementTokenFor(tenantId, license, revision)
  return {
    status: license.status,
    enforced: license.enforced,
    licensed: license.licensed,
    tier: license.tier,
    expiresAt: license.expiresAt?.toISOString() ?? null,
    entitlementToken,
  }
}
