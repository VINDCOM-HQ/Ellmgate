import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  EDITIONS_PAGE_URL,
  ENTERPRISE_GROUP_KEYS,
  enabledFeatureLabels,
  ENTERPRISE_SCALE_GROUP,
  enterpriseAdditions,
  expiryLabel,
  expiryWarning,
  hasStoredLicence,
  licenseHolderName,
  licenseStanding,
  type LicenseSummaryInput,
} from "./license-summary.ts"

const NOW = Date.parse("2026-12-13T00:00:00.000Z")
const DAY = 86_400_000

function input(overrides: Partial<LicenseSummaryInput>): LicenseSummaryInput {
  return { tier: "community", licensed: true, status: "active", expiresAt: null, gracePeriodUntil: null, ...overrides }
}

describe("licenseStanding", () => {
  it("treats an unlicensed deployment as not activated rather than as an active Community edition", () => {
    const standing = licenseStanding(input({ licensed: false, status: "active" }))
    expect(standing.edition).toBe("Not activated")
    expect(standing.statusLabel).toBeNull()
    expect(standing.tone).toBe("gray")
  })

  it("marks active Community and Enterprise licences green with the edition name", () => {
    expect(licenseStanding(input({}))).toMatchObject({ edition: "Community", statusLabel: "Active", tone: "green" })
    expect(licenseStanding(input({ tier: "enterprise" }))).toMatchObject({
      edition: "Enterprise",
      statusLabel: "Active",
      tone: "green",
      summary: "Every Enterprise feature is on.",
    })
  })

  it("warns during the grace period and names when it ends", () => {
    const standing = licenseStanding(input({ status: "grace_period", gracePeriodUntil: "2026-12-20T00:00:00.000Z" }))
    expect(standing.tone).toBe("amber")
    expect(standing.statusLabel).toBe("Grace period")
    expect(standing.summary).toContain(new Date("2026-12-20T00:00:00.000Z").toLocaleDateString())
  })

  it("shows ended licences in red with what to do next", () => {
    expect(licenseStanding(input({ licensed: false, status: "expired" }))).toMatchObject({ statusLabel: "Expired", tone: "red" })
    expect(licenseStanding(input({ licensed: false, status: "suspended" }))).toMatchObject({ statusLabel: "Suspended", tone: "red" })
    expect(licenseStanding(input({ licensed: false, status: "revoked" }))).toMatchObject({ statusLabel: "Revoked", tone: "red" })
  })
})

describe("expiry", () => {
  it("warns only for an active licence that expires within fourteen days", () => {
    const soon = new Date(NOW + 3 * DAY).toISOString()
    expect(expiryWarning(input({ expiresAt: soon }), NOW)).toBe("Expires in 3 days. Renew before then.")
    expect(expiryWarning(input({ expiresAt: new Date(NOW + DAY).toISOString() }), NOW)).toBe("Expires in 1 day. Renew before then.")
    expect(expiryWarning(input({ expiresAt: new Date(NOW + 30 * DAY).toISOString() }), NOW)).toBeNull()
    expect(expiryWarning(input({ expiresAt: null }), NOW)).toBeNull()
    expect(expiryWarning(input({ expiresAt: soon, status: "grace_period" }), NOW)).toBeNull()
  })

  it("labels a perpetual licence as never expiring and shows nothing without a licence", () => {
    expect(expiryLabel(input({}))).toBe("Never")
    expect(expiryLabel(input({ licensed: false }))).toBe("—")
  })

  it("counts an ended licence as stored", () => {
    expect(hasStoredLicence({ licensed: false, status: "expired" })).toBe(true)
    expect(hasStoredLicence({ licensed: false, status: "active" })).toBe(false)
  })
})

describe("enterpriseAdditions", () => {
  it("places every Enterprise catalogue feature in exactly one group", () => {
    const enterpriseKeys = License.FEATURE_CATALOG.filter((entry) => entry.minTier === "enterprise").map((entry) => entry.key)
    expect([...ENTERPRISE_GROUP_KEYS].sort()).toEqual([...enterpriseKeys].sort())
    expect(new Set(ENTERPRISE_GROUP_KEYS).size).toBe(ENTERPRISE_GROUP_KEYS.length)
    const groups = enterpriseAdditions(License.FEATURE_CATALOG).filter((group) => group.id !== ENTERPRISE_SCALE_GROUP.id)
    const labels = groups.flatMap((group) => group.features)
    expect(labels).toHaveLength(enterpriseKeys.length)
    expect(labels).not.toContain("Console assistant")
    expect(labels).toContain("HiveMind Wiki (coming soon)")
  })

  it("keeps a new Enterprise feature visible even before it is given a group", () => {
    const catalog = [...License.FEATURE_CATALOG, { key: "newFeature" as License.FeatureFlagKey, label: "New feature", minTier: "enterprise" }]
    const groups = enterpriseAdditions(catalog)
    expect(groups.at(-1)).toEqual({ id: "other", label: "More", features: ["New feature"] })
  })

  it("leads with the lifted Community limits", () => {
    expect(enterpriseAdditions(License.FEATURE_CATALOG)[0]).toEqual({
      id: "scale",
      label: "Scale",
      features: ["Unlimited models, custom personas and policies"],
    })
  })

  it("links to the marketing site's editions page", () => {
    expect(EDITIONS_PAGE_URL).toBe("https://ellmgate.ai/pricing")
  })
})

describe("enabledFeatureLabels", () => {
  it("lists only features this deployment can use now", () => {
    const labels = enabledFeatureLabels(License.FEATURE_CATALOG, { consoleAssistant: "available", oidcSso: "needs_enterprise" })
    expect(labels).toEqual(["Console assistant"])
    expect(enabledFeatureLabels(License.FEATURE_CATALOG, {})).toEqual([])
  })
})

describe("licenseHolderName", () => {
  it("prefers the organisation name recorded at activation", () => {
    expect(licenseHolderName({ companyName: "Corp Pty Ltd", registrantEmail: "a@corp.example" }, "Corp")).toBe("Corp Pty Ltd")
  })

  it("falls back to the deployment name when no usable activation record exists", () => {
    expect(licenseHolderName(null, "Corp")).toBe("Corp")
    expect(licenseHolderName({ companyName: "   " }, "Corp")).toBe("Corp")
    expect(licenseHolderName({ companyName: 42 }, "Corp")).toBe("Corp")
    expect(licenseHolderName(undefined, "  ")).toBeNull()
    expect(licenseHolderName(undefined, null)).toBeNull()
  })
})
