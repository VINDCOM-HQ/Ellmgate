import { describe, expect, it } from "bun:test"
import { License } from "./license"
import { findNavRouteFeature, isFeatureRouteLocked, resolveFeatureAccess } from "./license-access"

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

describe("edition flags", () => {
  it.each(["evaluations", "gatewayRequestLog", "auditExport", "documentRendering"] as const)("%s is an Enterprise catalogue flag", (key) => {
    expect(License.FEATURE_CATALOG.find((entry) => entry.key === key)?.minTier).toBe("enterprise")
    expect(License.DEFAULT_FEATURES.community[key]).toBe(false)
    expect(License.DEFAULT_FEATURES.enterprise[key]).toBe(true)
    expect(License.UNLICENSED_FEATURES[key]).toBe(false)
    expect(resolveFeatureAccess(community, key)).toBe("needs_enterprise")
    expect(resolveFeatureAccess(enterprise, key)).toBe("available")
  })

  it("parses the new flags from an issued feature set", () => {
    const parsed = License.FeaturesSchema.parse({ evaluations: true, gatewayRequestLog: false })
    expect(parsed.evaluations).toBe(true)
    expect(parsed.gatewayRequestLog).toBe(false)
  })

  it("fills flags missing from an older Enterprise licence from the tier defaults", () => {
    const issued = License.featuresForTier("enterprise", { advisor: true })
    expect(License.hasFeature(issued, "evaluations")).toBe(true)
    expect(License.hasFeature(issued, "gatewayRequestLog")).toBe(true)
    const communityIssued = License.featuresForTier("community", { consoleAssistant: true })
    expect(License.hasFeature(communityIssued, "evaluations")).toBe(false)
    expect(License.hasFeature(communityIssued, "gatewayRequestLog")).toBe(false)
  })

  it.each([
    ["/gateway-ops", "gatewayRequestLog"],
    ["/observability/traces", "siemExport"],
  ] as const)("maps the Enterprise page %s to the %s flag", (href, feature) => {
    expect(License.ENTERPRISE_NAV_ROUTES).toContainEqual({ href, feature })
    expect(findNavRouteFeature(href)).toBe(feature)
    expect(isFeatureRouteLocked(community, href)).toBe(true)
    expect(isFeatureRouteLocked(community, `${href}/abc`)).toBe(true)
    expect(isFeatureRouteLocked(enterprise, href)).toBe(false)
  })

  it("locks the security page and evaluations on Community", () => {
    expect(findNavRouteFeature("/security")).toBe("basicSecretScanning")
    expect(isFeatureRouteLocked(community, "/security")).toBe(true)
    expect(isFeatureRouteLocked(enterprise, "/security")).toBe(false)
    expect(findNavRouteFeature("/evals")).toBe("evaluations")
    expect(isFeatureRouteLocked(community, "/evals")).toBe(true)
    expect(isFeatureRouteLocked(community, "/evals/runs/abc")).toBe(true)
    expect(isFeatureRouteLocked(enterprise, "/evals")).toBe(false)
  })
})
