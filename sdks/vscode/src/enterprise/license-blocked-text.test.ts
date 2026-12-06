import { describe, expect, it } from "bun:test"
import { LicenseBlockedReason } from "@vindcom/platform-core/schemas/license-blocked-reason"
import { licenseBlockedText } from "./license-blocked-text"
import { LicenseBlockedCode } from "../panel/protocol"

describe("licenseBlockedText", () => {
  it("speaks exactly the shared licence codes", () => {
    expect(LicenseBlockedCode.options).toEqual(LicenseBlockedReason.Schema.options)
  })

  it("has its own fixed text for every licence code", () => {
    const texts = LicenseBlockedReason.Schema.options.map(licenseBlockedText)
    expect(new Set(texts).size).toBe(texts.length)
    expect(licenseBlockedText("license_expired")).toContain("expired")
    expect(licenseBlockedText("license_suspended")).toContain("suspended")
    expect(licenseBlockedText("license_revoked")).toContain("revoked")
    expect(licenseBlockedText("license_not_activated")).toContain("not activated")
  })
})
