import { License } from "./license"

export type FeatureAccess = "available" | "needs_community" | "needs_enterprise" | "unavailable"

export type LicenseAccessContext = {
  tier: License.Tier
  enforced: boolean
  licensed: boolean
  features: License.Features
}

function tierRank(tier: License.Tier): number {
  return tier === "enterprise" ? 2 : 1
}

function minTierForFeature(feature: License.FeatureFlagKey): License.Tier {
  const entry = License.FEATURE_CATALOG.find((item) => item.key === feature)
  return entry?.minTier ?? "enterprise"
}

function missingTierAccess(requiredTier: License.Tier): FeatureAccess {
  return requiredTier === "community" ? "needs_community" : "needs_enterprise"
}

export function resolveFeatureAccess(ctx: LicenseAccessContext, feature: License.FeatureFlagKey): FeatureAccess {
  if (ctx.enforced) {
    return "unavailable"
  }

  const requiredTier = minTierForFeature(feature)

  if (!ctx.licensed) {
    return missingTierAccess(requiredTier)
  }

  if (License.hasFeature(ctx.features, feature)) {
    return "available"
  }

  if (tierRank(ctx.tier) >= tierRank(requiredTier)) {
    return "available"
  }

  return missingTierAccess(requiredTier)
}

export function buildFeatureAccessMap(ctx: LicenseAccessContext): Record<License.FeatureFlagKey, FeatureAccess> {
  const map = {} as Record<License.FeatureFlagKey, FeatureAccess>
  for (const entry of License.FEATURE_CATALOG) {
    map[entry.key] = resolveFeatureAccess(ctx, entry.key)
  }
  return map
}

export function featureAccessMessage(access: FeatureAccess): string | null {
  if (access === "needs_community") {
    return "This feature requires a Community or Enterprise license."
  }
  if (access === "needs_enterprise") {
    return "This feature requires an Enterprise license."
  }
  if (access === "unavailable") {
    return "License verification is stale or unavailable. Activate or renew your license."
  }
  return null
}

export function findNavRouteFeature(href: string): License.FeatureFlagKey | null {
  const communityMatch = License.COMMUNITY_NAV_ROUTES.find(
    (route) => href === route.href || href.startsWith(`${route.href}/`),
  )
  if (communityMatch) return communityMatch.feature

  const enterpriseMatch = License.ENTERPRISE_NAV_ROUTES.find(
    (route) => href === route.href || href.startsWith(`${route.href}/`),
  )
  if (enterpriseMatch) return enterpriseMatch.feature

  return null
}

export function isFeatureRouteLocked(ctx: LicenseAccessContext, href: string): boolean {
  const feature = findNavRouteFeature(href)
  if (!feature) return false
  return resolveFeatureAccess(ctx, feature) !== "available"
}
