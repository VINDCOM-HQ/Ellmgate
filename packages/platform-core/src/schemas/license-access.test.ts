import { describe, expect, it } from "bun:test"
import { License } from "./license"
import {
  buildFeatureAccessMap,
  findNavRouteFeature,
  isFeatureRouteLocked,
  resolveFeatureAccess,
} from "./license-access"

describe("license-access", () => {
  it("community tier unlocks console assistant but locks enterprise features", () => {
    const ctx = {
      tier: "community" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    }

    expect(resolveFeatureAccess(ctx, "consoleAssistant")).toBe("available")
    expect(resolveFeatureAccess(ctx, "advisor")).toBe("needs_enterprise")
    expect(resolveFeatureAccess(ctx, "dataProtection")).toBe("needs_enterprise")
    expect(resolveFeatureAccess(ctx, "basicSecretScanning")).toBe("needs_enterprise")
  })

  it("gates the security policies route on the Enterprise security policies feature", () => {
    expect(findNavRouteFeature("/security")).toBe("basicSecretScanning")
    const community = {
      tier: "community" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    }
    const enterprise = {
      tier: "enterprise" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.enterprise,
    }
    expect(isFeatureRouteLocked(community, "/security")).toBe(true)
    expect(isFeatureRouteLocked(enterprise, "/security")).toBe(false)
  })

  it("ignores a stored security policies grant on a Community licence", () => {
    expect(License.featuresForTier("community", { basicSecretScanning: true }).basicSecretScanning).toBe(false)
    expect(License.featuresForTier("enterprise", { basicSecretScanning: true }).basicSecretScanning).toBe(true)
    expect(License.featuresForTier("community", { consoleAssistant: true }).basicSecretScanning).toBe(false)
  })

  it("no longer carries the retired vulnerability scanning flag", () => {
    expect(License.FEATURE_CATALOG.map((entry): string => entry.key)).not.toContain("sast")
    expect("sast" in License.DEFAULT_FEATURES.enterprise).toBe(false)
    expect("sast" in License.DEFAULT_FEATURES.community).toBe(false)
    expect(License.FeaturesSchema.safeParse({ basicSecretScanning: true, sast: true }).success).toBe(true)
  })

  it("gates the audit trail + observability views on dedicated enterprise features", () => {
    expect(findNavRouteFeature("/audit-trail")).toBe("auditTrail")
    expect(findNavRouteFeature("/observability/sessions")).toBe("sessionObservability")
    expect(findNavRouteFeature("/observability/logs")).toBe("observabilityLogs")

    const community = {
      tier: "community" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    }
    const enterprise = {
      tier: "enterprise" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.enterprise,
    }
    expect(resolveFeatureAccess(community, "auditTrail")).toBe("needs_enterprise")
    expect(resolveFeatureAccess(enterprise, "auditTrail")).toBe("available")
  })

  it("unactivated deployment needs community for every community feature", () => {
    const ctx = {
      tier: License.DEFAULT_TIER,
      enforced: false,
      licensed: false,
      features: License.UNLICENSED_FEATURES,
    }

    expect(resolveFeatureAccess(ctx, "consoleAssistant")).toBe("needs_community")
    expect(resolveFeatureAccess(ctx, "basicSecretScanning")).toBe("needs_enterprise")
    expect(resolveFeatureAccess(ctx, "advisor")).toBe("needs_enterprise")
  })

  it("enforced license marks features unavailable", () => {
    const ctx = {
      tier: "enterprise" as const,
      enforced: true,
      licensed: true,
      features: License.DEFAULT_FEATURES.enterprise,
    }

    expect(resolveFeatureAccess(ctx, "advisor")).toBe("unavailable")
  })

  it("buildFeatureAccessMap covers catalog keys", () => {
    const ctx = {
      tier: "community" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    }
    const map = buildFeatureAccessMap(ctx)
    expect(Object.keys(map).length).toBe(License.FEATURE_CATALOG.length)
  })

  it("findNavRouteFeature maps console assistant to community feature", () => {
    expect(findNavRouteFeature("/console-assistant")).toBe("consoleAssistant")
    expect(findNavRouteFeature("/advisor")).toBe("advisor")
    expect(findNavRouteFeature("/license")).toBeNull()
  })

  it("isFeatureRouteLocked locks console assistant while unactivated", () => {
    const ctx = {
      tier: License.DEFAULT_TIER,
      enforced: false,
      licensed: false,
      features: License.UNLICENSED_FEATURES,
    }
    expect(isFeatureRouteLocked(ctx, "/console-assistant")).toBe(true)
    expect(isFeatureRouteLocked(ctx, "/license")).toBe(false)
  })

  it("enterprise tier includes every Enterprise navigation feature by default", () => {
    for (const route of License.ENTERPRISE_NAV_ROUTES) {
      expect(`${route.href}:${License.DEFAULT_FEATURES.enterprise[route.feature]}`).toBe(`${route.href}:true`)
      expect(`${route.href}:${License.DEFAULT_FEATURES.community[route.feature]}`).toBe(`${route.href}:false`)
      expect(`${route.href}:${License.UNLICENSED_FEATURES[route.feature]}`).toBe(`${route.href}:false`)
    }
  })

  it("findNavRouteFeature maps every Enterprise route and its sub-pages to its feature", () => {
    for (const route of License.ENTERPRISE_NAV_ROUTES) {
      expect(findNavRouteFeature(route.href)).toBe(route.feature)
      expect(findNavRouteFeature(`${route.href}/review`)).toBe(route.feature)
    }
  })

  it("enterpriseNavRouteFor and featureLabelOf answer from the catalogue", () => {
    for (const route of License.ENTERPRISE_NAV_ROUTES) {
      expect(License.enterpriseNavRouteFor(`${route.href}/x`)?.feature).toBe(route.feature)
      expect(License.featureLabelOf(route.feature)).toBe(
        License.FEATURE_CATALOG.find((entry) => entry.key === route.feature)?.label ?? "",
      )
      expect(License.featureFlagKeyOf(route.feature)).toBe(route.feature)
    }
    expect(License.enterpriseNavRouteFor("/models")).toBeNull()
    expect(License.featureFlagKeyOf("notAFeature")).toBeNull()
  })

  it("findNavRouteFeature gates the identity provider page on oidcSso and leaves settings ungated", () => {
    expect(findNavRouteFeature("/identity-provider")).toBe("oidcSso")
    expect(findNavRouteFeature("/settings")).toBeNull()
    expect(License.ENTERPRISE_NAV_ROUTES).toContainEqual({ href: "/identity-provider", feature: "oidcSso" })
    expect(License.ENTERPRISE_NAV_ROUTES.some((route) => route.href === "/settings")).toBe(false)
  })

  it("isFeatureRouteLocked locks the identity provider page on community tier, unlocks on enterprise", () => {
    const community = {
      tier: "community" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    }
    const enterprise = {
      tier: "enterprise" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.enterprise,
    }
    expect(isFeatureRouteLocked(community, "/identity-provider")).toBe(true)
    expect(isFeatureRouteLocked(enterprise, "/identity-provider")).toBe(false)
    expect(isFeatureRouteLocked(community, "/settings")).toBe(false)
  })

  it("isFeatureRouteLocked locks hive mind (wiki) on community tier, unlocks on enterprise", () => {
    const community = {
      tier: "community" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.community,
    }
    const enterprise = {
      tier: "enterprise" as const,
      enforced: false,
      licensed: true,
      features: License.DEFAULT_FEATURES.enterprise,
    }
    expect(isFeatureRouteLocked(community, "/wiki")).toBe(true)
    expect(isFeatureRouteLocked(enterprise, "/wiki")).toBe(false)
  })

  it("normalizeFeatures maps legacy auditExport and ssoEntra", () => {
    const normalized = License.normalizeFeatures({
      auditExport: true,
      ssoEntra: true,
    })
    expect(normalized.siemExport).toBe(true)
    expect(normalized.oidcSso).toBe(true)
  })
})
