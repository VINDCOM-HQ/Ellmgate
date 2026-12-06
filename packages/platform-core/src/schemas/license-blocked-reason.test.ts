import { describe, expect, it } from "bun:test"
import { LicenseBlockedReason } from "./license-blocked-reason"

describe("LicenseBlockedReason", () => {
  it("names each licence state that blocks agents with its own code", () => {
    expect(LicenseBlockedReason.forStatus("expired")).toBe("license_expired")
    expect(LicenseBlockedReason.forStatus("suspended")).toBe("license_suspended")
    expect(LicenseBlockedReason.forStatus("revoked")).toBe("license_revoked")
  })

  it("reports every other unlicensed state as not activated", () => {
    for (const status of ["active", "deactivated", "grace_period", ""]) {
      expect(LicenseBlockedReason.forStatus(status)).toBe("license_not_activated")
    }
  })

  it("accepts only the closed codes", () => {
    expect(LicenseBlockedReason.Schema.options).toEqual([
      "license_not_activated",
      "license_expired",
      "license_suspended",
      "license_revoked",
    ])
    expect(LicenseBlockedReason.Schema.safeParse("Not activated. Ask your administrator.").success).toBe(false)
  })
})
