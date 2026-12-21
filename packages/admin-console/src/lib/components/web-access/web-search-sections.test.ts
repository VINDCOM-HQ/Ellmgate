import { describe, expect, it } from "bun:test"
import {
  POLICY_SECTION_IDS,
  savedPolicyState,
  sectionFromHash,
  webSearchPageAccess,
  webSearchSections,
  webThreatFeedsAvailable,
} from "./web-search-sections"

const ENTERPRISE = { webThreatFeeds: "available" }
const COMMUNITY = { webThreatFeeds: "needs_enterprise" }

function sectionIds(data: unknown): string[] {
  return webSearchSections(webSearchPageAccess(data)).map((section) => section.id)
}

describe("webThreatFeedsAvailable", () => {
  it("is true only with the webThreatFeeds licence flag available", () => {
    expect(webThreatFeedsAvailable({ licenseFeatureAccess: ENTERPRISE })).toBe(true)
    for (const webThreatFeeds of ["needs_enterprise", "needs_community", "unavailable", "bogus", undefined, 1]) {
      expect(webThreatFeedsAvailable({ licenseFeatureAccess: { webThreatFeeds } })).toBe(false)
    }
  })

  it("treats missing or malformed page data as Community", () => {
    expect(webThreatFeedsAvailable({})).toBe(false)
    expect(webThreatFeedsAvailable(null)).toBe(false)
    expect(webThreatFeedsAvailable({ licenseFeatureAccess: "available" })).toBe(false)
  })
})

describe("webSearchPageAccess", () => {
  it("lets an AI administrator save, test domains, read activity and see the search service", () => {
    expect(webSearchPageAccess({ permissionFlags: { manage_ai: true }, licenseFeatureAccess: COMMUNITY })).toEqual({
      canSave: true,
      canTestDomains: true,
      canSeeActivity: true,
      canSeeSearchService: true,
      threatFeeds: false,
    })
  })

  it("gives a configuration reader the search service status but no save, test or activity", () => {
    expect(webSearchPageAccess({ permissionFlags: { view_configuration: true }, licenseFeatureAccess: COMMUNITY })).toEqual({
      canSave: false,
      canTestDomains: false,
      canSeeActivity: false,
      canSeeSearchService: true,
      threatFeeds: false,
    })
  })

  it("ignores flags that are not exactly true", () => {
    const access = webSearchPageAccess({ permissionFlags: { manage_ai: "true", view_configuration: 1 } })
    expect(access.canSave).toBe(false)
    expect(access.canSeeSearchService).toBe(false)
  })

  it("shows threat feeds only to a security reader or manager with the Enterprise licence", () => {
    expect(webSearchPageAccess({ permissionFlags: { manage_security: true }, licenseFeatureAccess: ENTERPRISE }).threatFeeds).toBe(true)
    expect(webSearchPageAccess({ permissionFlags: { view_configuration: true }, licenseFeatureAccess: ENTERPRISE }).threatFeeds).toBe(true)
    expect(webSearchPageAccess({ permissionFlags: { manage_ai: true }, licenseFeatureAccess: ENTERPRISE }).threatFeeds).toBe(false)
    expect(webSearchPageAccess({ permissionFlags: { manage_security: true }, licenseFeatureAccess: COMMUNITY }).threatFeeds).toBe(false)
  })
})

describe("webSearchSections", () => {
  it("leaves threat feeds out entirely in Community, with no upsell section", () => {
    const ids = sectionIds({ permissionFlags: { manage_ai: true, manage_security: true }, licenseFeatureAccess: COMMUNITY })
    expect(ids).toEqual(["rules", "domains", "privacy", "test", "search-service", "activity"])
  })

  it("adds threat feeds with the Enterprise licence", () => {
    const ids = sectionIds({ permissionFlags: { manage_ai: true, manage_security: true }, licenseFeatureAccess: ENTERPRISE })
    expect(ids).toEqual(["rules", "domains", "privacy", "test", "threat-feeds", "search-service", "activity"])
  })

  it("shows a configuration reader the policy and the search service only", () => {
    expect(sectionIds({ permissionFlags: { view_configuration: true } })).toEqual(["rules", "domains", "privacy", "search-service"])
  })

  it("always starts with the policy sections, which share one Save", () => {
    expect(sectionIds({}).slice(0, 3)).toEqual(["rules", "domains", "privacy"])
    expect([...POLICY_SECTION_IDS]).toEqual(["rules", "domains", "privacy"])
  })
})

describe("sectionFromHash", () => {
  const sections = webSearchSections(webSearchPageAccess({ permissionFlags: { manage_ai: true } }))

  it("opens the section named in the address", () => {
    expect(sectionFromHash("#activity", sections)).toBe("activity")
    expect(sectionFromHash("search-service", sections)).toBe("search-service")
  })

  it("falls back to Rules for an unknown or hidden section", () => {
    expect(sectionFromHash("", sections)).toBe("rules")
    expect(sectionFromHash("#threat-feeds", sections)).toBe("rules")
    expect(sectionFromHash("#<script>", sections)).toBe("rules")
  })
})

describe("savedPolicyState", () => {
  it("names the saved enforcement in colour and words", () => {
    expect(savedPolicyState({ enabled: true, enforcement: "enforce" })).toEqual({ label: "Enforced", tone: "badge-green" })
    expect(savedPolicyState({ enabled: true, enforcement: "observe" })).toEqual({ label: "Observe only", tone: "badge-amber" })
    expect(savedPolicyState({ enabled: false, enforcement: "enforce" })).toEqual({ label: "Off", tone: "badge-gray" })
  })
})
