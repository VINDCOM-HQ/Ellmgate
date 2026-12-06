import { describe, expect, test } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  CLEARING_VERIFY_REASONS,
  resolveStoredLicenseStartupResult,
  SUSPENDING_VERIFY_REASONS,
} from "./license-stored-verification"

describe("resolveStoredLicenseStartupResult", () => {
  test.each([...CLEARING_VERIFY_REASONS])("clears the stored licence for %s", (reason) => {
    const result = resolveStoredLicenseStartupResult({ verification: { valid: false, reason } })
    expect(result).toEqual({ outcome: "cleared", reason })
  })

  test.each([...SUSPENDING_VERIFY_REASONS])("suspends but keeps credentials for %s", (reason) => {
    const result = resolveStoredLicenseStartupResult({ verification: { valid: false, reason } })
    expect(result).toEqual({ outcome: "suspended", reason })
  })

  test("accepts valid verification", () => {
    const result = resolveStoredLicenseStartupResult({
      verification: { valid: true, tier: "community", expiresAt: null },
    })
    expect(result).toEqual({ outcome: "verified" })
  })

  test("suspends rather than clears when the reason is missing or unknown", () => {
    expect(resolveStoredLicenseStartupResult({ verification: { valid: false } })).toEqual({
      outcome: "suspended",
      reason: "verification_failed",
    })
    expect(resolveStoredLicenseStartupResult({ verification: { valid: false, reason: "grace_period" } })).toEqual({
      outcome: "suspended",
      reason: "grace_period",
    })
  })

  test("classifies only closed verify reasons and never one twice", () => {
    const classified = [...CLEARING_VERIFY_REASONS, ...SUSPENDING_VERIFY_REASONS]
    expect(new Set(classified).size).toBe(classified.length)
    for (const reason of classified) {
      expect(License.VerifyReasonSchema.safeParse(reason).success).toBe(true)
    }
  })
})
