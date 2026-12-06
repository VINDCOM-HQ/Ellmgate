import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  buildFeatureAccessMap,
  featureAccessMessage,
  isFeatureRouteLocked,
  resolveFeatureAccess,
  type FeatureAccess,
  type LicenseAccessContext,
} from "@vindcom/platform-core/schemas/license-access"
import { getEffectiveLicense, type EffectiveLicense, type LicenseTransaction } from "#lib/server/license-enforcement.ts"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"

export type EffectiveLicenseContext = EffectiveLicense & {
  features: License.Features
  featureAccess: Record<License.FeatureFlagKey, FeatureAccess>
}

export type { FeatureAccess, LicenseAccessContext }

export { buildFeatureAccessMap, featureAccessMessage, isFeatureRouteLocked, resolveFeatureAccess }

function normalizeTier(value: string | null | undefined): License.Tier {
  if (value === "community" || value === "enterprise") return value
  return License.DEFAULT_TIER
}

function mergeFeatures(tier: License.Tier, stored: Record<string, unknown> | null | undefined): License.Features {
  const parsed = License.FeaturesSchema.safeParse(stored ?? {})
  const overrides = parsed.success ? parsed.data : undefined
  return License.featuresForTier(tier, overrides)
}

function toAccessContext(ctx: LicenseAccessContext): LicenseAccessContext {
  return {
    tier: ctx.tier,
    enforced: ctx.enforced,
    licensed: ctx.licensed,
    features: ctx.features,
  }
}

export async function getEffectiveLicenseContext(
  tenantId: string,
  transaction?: LicenseTransaction,
): Promise<EffectiveLicenseContext> {
  const { resolveE2eWikiFixtureLicense } = await import("#lib/server/e2e-wiki-fixture.ts")
  const fixture = resolveE2eWikiFixtureLicense(tenantId)
  if (fixture) return fixture

  const license = await getEffectiveLicense(tenantId, transaction)

  if (!license.licensed) {
    const features = { ...License.UNLICENSED_FEATURES }
    const base = {
      ...license,
      tier: License.DEFAULT_TIER,
      features,
    }
    return {
      ...base,
      featureAccess: buildFeatureAccessMap(toAccessContext(base)),
    }
  }

  const [tenant] = await (transaction ?? db())
    .select({ licenseFeatures: tenantTable.licenseFeatures })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)

  const tier = normalizeTier(license.tier)
  const features = mergeFeatures(tier, tenant?.licenseFeatures ?? undefined)
  const base = {
    ...license,
    tier,
    features,
  }
  return {
    ...base,
    featureAccess: buildFeatureAccessMap(toAccessContext(base)),
  }
}

export function hasLicenseFeature(ctx: EffectiveLicenseContext, feature: License.FeatureFlagKey): boolean {
  return License.hasFeature(ctx.features, feature)
}

export function getFeatureAccess(ctx: EffectiveLicenseContext, feature: License.FeatureFlagKey): FeatureAccess {
  return resolveFeatureAccess(toAccessContext(ctx), feature)
}

export async function requireLicenseFeature(
  tenantId: string,
  feature: License.FeatureFlagKey,
): Promise<EffectiveLicenseContext> {
  const ctx = await getEffectiveLicenseContext(tenantId)
  const access = getFeatureAccess(ctx, feature)
  const message = featureAccessMessage(access)
  if (message) {
    throw licenseFeatureRequired(message, feature)
  }
  return ctx
}

export async function requireEnterpriseFeature(
  tenantId: string,
  feature: License.FeatureFlagKey,
): Promise<EffectiveLicenseContext> {
  return requireLicenseFeature(tenantId, feature)
}
