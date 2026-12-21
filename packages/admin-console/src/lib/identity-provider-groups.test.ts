import { describe, expect, it } from "bun:test"
import { identityProviderGroupsAccess, identityProviderGroupsAvailable } from "./identity-provider-groups"

describe("identityProviderGroupsAvailable", () => {
  it("is true only when the identity provider licence flag is available", () => {
    expect(identityProviderGroupsAvailable({ licenseFeatureAccess: { oidcSso: "available" } })).toBe(true)
    for (const oidcSso of ["needs_enterprise", "needs_community", "unavailable", "bogus", undefined, 1]) {
      expect(identityProviderGroupsAvailable({ licenseFeatureAccess: { oidcSso } })).toBe(false)
    }
  })

  it("treats missing or malformed page data as Community", () => {
    expect(identityProviderGroupsAvailable({})).toBe(false)
    expect(identityProviderGroupsAvailable({ licenseFeatureAccess: null })).toBe(false)
    expect(identityProviderGroupsAvailable({ licenseFeatureAccess: "available" })).toBe(false)
    expect(identityProviderGroupsAvailable(null)).toBe(false)
    expect(identityProviderGroupsAvailable(undefined)).toBe(false)
  })

  it("does not take a configured identity provider as the edition signal", () => {
    expect(identityProviderGroupsAvailable({ ssoConfigured: true, licenseFeatureAccess: {} })).toBe(false)
  })
})

describe("identityProviderGroupsAccess", () => {
  it("is unavailable without the licence, whether or not an identity provider is configured", () => {
    expect(
      identityProviderGroupsAccess({ ssoConfigured: true, licenseFeatureAccess: { oidcSso: "needs_enterprise" } }),
    ).toBe("unavailable")
    expect(identityProviderGroupsAccess({ ssoConfigured: false })).toBe("unavailable")
  })

  it("is unconfigured when licensed before an identity provider is configured", () => {
    expect(identityProviderGroupsAccess({ ssoConfigured: false, licenseFeatureAccess: { oidcSso: "available" } })).toBe(
      "unconfigured",
    )
    expect(identityProviderGroupsAccess({ licenseFeatureAccess: { oidcSso: "available" } })).toBe("unconfigured")
  })

  it("is available when licensed and configured", () => {
    expect(identityProviderGroupsAccess({ ssoConfigured: true, licenseFeatureAccess: { oidcSso: "available" } })).toBe(
      "available",
    )
  })
})
