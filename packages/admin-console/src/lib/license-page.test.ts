import { describe, expect, it } from "bun:test"
import { hasEnterpriseLicenseKeyInput } from "./license-page"

describe("license-page", () => {
  it("detects when an enterprise license key input is present", () => {
    expect(hasEnterpriseLicenseKeyInput("")).toBe(false)
    expect(hasEnterpriseLicenseKeyInput("   ")).toBe(false)
    expect(hasEnterpriseLicenseKeyInput("ENTERPRISE-LICENSE-test")).toBe(true)
  })
})
