import { describe, expect, test } from "bun:test"
import {
  isFeatureLicensed,
  licenseActivationCtaLabel,
  licenseActivationHref,
  toFeatureAccess,
} from "./license-feature-ui"

describe("license-feature-ui", () => {
  test("isFeatureLicensed is true only for available", () => {
    expect(isFeatureLicensed("available")).toBe(true)
    expect(isFeatureLicensed("needs_enterprise")).toBe(false)
    expect(isFeatureLicensed("needs_community")).toBe(false)
    expect(isFeatureLicensed("unavailable")).toBe(false)
  })

  test("licenseActivationHref points to activation section", () => {
    expect(licenseActivationHref("needs_enterprise")).toBe("/license#license-activation")
    expect(licenseActivationHref("unavailable")).toBe("/license")
  })

  test("licenseActivationCtaLabel describes required tier", () => {
    expect(licenseActivationCtaLabel("needs_enterprise")).toBe("Activate Enterprise")
    expect(licenseActivationCtaLabel("needs_community")).toBe("Activate Community")
  })

  test("toFeatureAccess accepts known access values and falls back for anything else", () => {
    expect(toFeatureAccess("available", "needs_enterprise")).toBe("available")
    expect(toFeatureAccess("needs_community", "needs_enterprise")).toBe("needs_community")
    expect(toFeatureAccess(undefined, "needs_enterprise")).toBe("needs_enterprise")
    expect(toFeatureAccess("granted", "needs_enterprise")).toBe("needs_enterprise")
    expect(toFeatureAccess(1, "unavailable")).toBe("unavailable")
  })
})
