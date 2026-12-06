import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  buildFeatureAccessMap,
  featureAccessMessage,
  resolveFeatureAccess,
} from "@vindcom/platform-core/schemas/license-access"

function hasLicenseFeature(ctx: { features: License.Features }, feature: License.FeatureFlagKey): boolean {
  return License.hasFeature(ctx.features, feature)
}

describe("license feature helpers", () => {
  it("community tier includes consoleAssistant", () => {
    expect(License.DEFAULT_FEATURES.community.consoleAssistant).toBe(true)
    expect(License.DEFAULT_FEATURES.community.siemExport).toBe(false)
  })

  it("unlicensed features exclude everything, including basicSecretScanning", () => {
    expect(License.UNLICENSED_FEATURES.consoleAssistant).toBe(false)
    expect(License.UNLICENSED_FEATURES.basicSecretScanning).toBe(false)
  })

  it("security policies are an Enterprise feature that Community does not carry", () => {
    expect(License.DEFAULT_FEATURES.community.basicSecretScanning).toBe(false)
    expect(License.DEFAULT_FEATURES.enterprise.basicSecretScanning).toBe(true)
    expect(License.FEATURE_CATALOG.find((entry) => entry.key === "basicSecretScanning")?.minTier).toBe("enterprise")
    expect(License.ENTERPRISE_NAV_ROUTES).toContainEqual({ href: "/security", feature: "basicSecretScanning" })
  })

  it("enterprise tier enables enterprise flags", () => {
    expect(License.DEFAULT_FEATURES.enterprise.consoleAssistant).toBe(true)
    expect(License.DEFAULT_FEATURES.enterprise.siemExport).toBe(true)
    expect(License.DEFAULT_FEATURES.enterprise.advisor).toBe(true)
    expect(License.DEFAULT_FEATURES.enterprise.dataProtection).toBe(true)
  })

  it("hasLicenseFeature returns true when feature enabled", () => {
    const ctx = {
      features: License.DEFAULT_FEATURES.community,
    }
    expect(hasLicenseFeature(ctx, "consoleAssistant")).toBe(true)
    expect(hasLicenseFeature(ctx, "siemExport")).toBe(false)
  })

  it("featuresForTier merges overrides with legacy aliases", () => {
    const merged = License.featuresForTier("enterprise", { siemExport: false, auditExport: true })
    expect(merged.consoleAssistant).toBe(true)
    expect(merged.siemExport).toBe(true)
  })

  it("featuresForTier drops a legacy Enterprise alias from a Community licence", () => {
    const merged = License.featuresForTier("community", { auditExport: true })
    expect(merged.consoleAssistant).toBe(true)
    expect(merged.siemExport).toBe(false)
    expect(merged.auditExport).toBe(false)
  })

  it("unactivated deployment zeroes premium features", () => {
    const unlicensedFeatures = { ...License.UNLICENSED_FEATURES }
    expect(unlicensedFeatures.consoleAssistant).toBe(false)
  })

  it("resolveFeatureAccess distinguishes community and enterprise requirements", () => {
    const communityCtx = {
      tier: "community" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    }
    expect(resolveFeatureAccess(communityCtx, "consoleAssistant")).toBe("available")
    expect(resolveFeatureAccess(communityCtx, "advisor")).toBe("needs_enterprise")
    expect(featureAccessMessage("needs_enterprise")).toContain("Enterprise")
  })

  it("buildFeatureAccessMap includes all catalog entries", () => {
    const map = buildFeatureAccessMap({
      tier: "community",
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    })
    expect(Object.keys(map).length).toBe(License.FEATURE_CATALOG.length)
  })
})

describe("web threat feeds entitlement", () => {
  it("is an Enterprise capability that Community and unlicensed tenants do not get", () => {
    expect(License.DEFAULT_FEATURES.enterprise.webThreatFeeds).toBe(true)
    expect(License.DEFAULT_FEATURES.community.webThreatFeeds).toBe(false)
    expect(License.UNLICENSED_FEATURES.webThreatFeeds).toBe(false)
    expect(License.FEATURE_CATALOG.find((feature) => feature.key === "webThreatFeeds")?.minTier).toBe("enterprise")
    expect(License.hasFeature(License.featuresForTier("community"), "webThreatFeeds")).toBe(false)
    expect(License.hasFeature(License.featuresForTier("enterprise"), "webThreatFeeds")).toBe(true)
  })

  it("stays on for an Enterprise licence issued before the flag existed", () => {
    expect(License.hasFeature(License.featuresForTier("enterprise", { hiveMind: true }), "webThreatFeeds")).toBe(true)
  })
})
