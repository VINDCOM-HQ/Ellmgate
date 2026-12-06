import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { licenseRevision, type StoredLicenceState } from "./license-revision"

const EXPIRES_AT = new Date("2027-11-27T00:00:00.000Z")
const BEFORE_EXPIRY = Date.parse("2026-11-27T00:00:00.000Z")

const stored = (extra: Partial<StoredLicenceState> = {}): StoredLicenceState => ({
  licenseKeyEnc: "sealed-licence-key",
  tenantApiKeyEnc: "sealed-tenant-api-key",
  licenseTier: "enterprise",
  licenseStatus: "active",
  licenseFeatures: { advisor: true, dataProtection: true },
  licenseExpiresAt: EXPIRES_AT,
  gracePeriodUntil: null,
  ...extra,
})

describe("licenseRevision", () => {
  it("is the same for the same stored licence", () => {
    expect(licenseRevision(stored(), BEFORE_EXPIRY)).toBe(licenseRevision(stored(), BEFORE_EXPIRY))
  })

  it.each<[string, Partial<StoredLicenceState>]>([
    ["a new licence key (activation or re-activation)", { licenseKeyEnc: "sealed-other-licence-key" }],
    ["a cleared licence (deactivation)", { licenseKeyEnc: null, tenantApiKeyEnc: null }],
    ["a new tenant API key", { tenantApiKeyEnc: "sealed-other-api-key" }],
    ["the tier (upgrade or downgrade)", { licenseTier: "community" }],
    ["the status (suspension)", { licenseStatus: "suspended" }],
    ["the features", { licenseFeatures: { advisor: false, dataProtection: true } }],
    ["the expiry", { licenseExpiresAt: new Date("2028-11-27T00:00:00.000Z") }],
    ["the grace period", { gracePeriodUntil: new Date("2027-12-04T00:00:00.000Z") }],
  ])("changes with %s", (_label, change) => {
    expect(licenseRevision(stored(change), BEFORE_EXPIRY)).not.toBe(licenseRevision(stored(), BEFORE_EXPIRY))
  })

  it("does not depend on the order the features were stored in", () => {
    const reordered = stored({ licenseFeatures: { dataProtection: true, advisor: true } })
    expect(licenseRevision(reordered, BEFORE_EXPIRY)).toBe(licenseRevision(stored(), BEFORE_EXPIRY))
  })

  it("changes when the licence expires and again when its grace period ends, with no write", () => {
    const graceEnd = EXPIRES_AT.getTime() + License.GRACE_PERIOD_DAYS * License.MS_PER_DAY
    const current = licenseRevision(stored(), EXPIRES_AT.getTime() - 1)
    const grace = licenseRevision(stored(), EXPIRES_AT.getTime())
    const ended = licenseRevision(stored(), graceEnd)
    expect(new Set([current, grace, ended]).size).toBe(3)
    expect(licenseRevision(stored(), graceEnd - 1)).toBe(grace)
  })

  it("ends the grace period at the stored grace period end when the activation server set one", () => {
    const gracePeriodUntil = new Date(EXPIRES_AT.getTime() + 2 * License.MS_PER_DAY)
    const withGrace = stored({ gracePeriodUntil })
    expect(licenseRevision(withGrace, gracePeriodUntil.getTime() - 1)).not.toBe(
      licenseRevision(withGrace, gracePeriodUntil.getTime()),
    )
  })

  it("ends the grace period at the stored grace period end even when no expiry is stored", () => {
    const gracePeriodUntil = new Date("2026-12-04T00:00:00.000Z")
    const graceOnly = stored({ licenseExpiresAt: null, gracePeriodUntil })
    expect(licenseRevision(graceOnly, gracePeriodUntil.getTime() - 1)).not.toBe(
      licenseRevision(graceOnly, gracePeriodUntil.getTime()),
    )
  })

  it("never changes over time for a licence without an expiry", () => {
    const perpetual = stored({ licenseExpiresAt: null })
    expect(licenseRevision(perpetual, BEFORE_EXPIRY)).toBe(licenseRevision(perpetual, Date.parse("2099-01-01")))
  })

  it("never carries the stored credentials", () => {
    const revision = licenseRevision(stored(), BEFORE_EXPIRY)
    expect(revision).not.toContain("sealed")
    expect(revision).toMatch(/^[0-9a-f]{64}$/)
  })
})
