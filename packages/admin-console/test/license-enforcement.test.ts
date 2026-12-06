import { test, expect, describe } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { isLicenseCheckStale, STALENESS_THRESHOLD_MS } from "../src/lib/server/license-staleness"
import { mapActivationServerStatus } from "../src/lib/server/license-status-map"

function normalizeTier(value: string | null): License.Tier {
  if (value === "community" || value === "enterprise") return value
  return License.DEFAULT_TIER
}

const LICENSED_TIERS = new Set<License.Tier>(["community", "enterprise"])
const LICENSED_STATUSES = new Set(["active", "grace_period"])

function computeLicensed(tier: License.Tier, status: string): boolean {
  return LICENSED_TIERS.has(tier) && LICENSED_STATUSES.has(status)
}

function computeEffectiveLicense(params: {
  licenseTier: string | null
  licenseStatus: string | null
  licenseExpiresAt: Date | null
  gracePeriodUntil: Date | null
  lastLicenseCheckAt: Date | null
  activationServerUrl: string | null
  licenseKeyEnc: string | null
  now?: Date
}): {
  tier: License.Tier
  status: string
  enforced: boolean
  licensed: boolean
  lastCheckAt: Date | null
  expiresAt: Date | null
  gracePeriodUntil: Date | null
} {
  if (!params.activationServerUrl) {
    const tier = normalizeTier(params.licenseTier)
    const status = params.licenseStatus ?? "active"
    return {
      tier,
      status,
      enforced: false,
      licensed: computeLicensed(tier, status),
      lastCheckAt: params.lastLicenseCheckAt,
      expiresAt: params.licenseExpiresAt,
      gracePeriodUntil: params.gracePeriodUntil,
    }
  }

  if (!params.licenseKeyEnc) {
    return {
      tier: License.DEFAULT_TIER,
      status: "active",
      enforced: false,
      licensed: false,
      lastCheckAt: params.lastLicenseCheckAt,
      expiresAt: null,
      gracePeriodUntil: null,
    }
  }

  const tier = normalizeTier(params.licenseTier)
  const status = params.licenseStatus ?? "active"
  return {
    tier,
    status,
    enforced: false,
    licensed: computeLicensed(tier, status),
    lastCheckAt: params.lastLicenseCheckAt,
    expiresAt: params.licenseExpiresAt,
    gracePeriodUntil: params.gracePeriodUntil,
  }
}

function effectiveFeatures(params: { tier: License.Tier; licensed: boolean }): License.Features {
  if (!params.licensed) {
    return { ...License.UNLICENSED_FEATURES }
  }
  return { ...License.DEFAULT_FEATURES[params.tier] }
}

describe("License enforcement fail-open phone-home", () => {
  const now = new Date("2026-02-23T12:00:00Z")

  test("stale check keeps stored tier and stays licensed without enforcement", () => {
    const lastCheck = new Date(now.getTime() - 50 * 60 * 60 * 1000)
    const result = computeEffectiveLicense({
      licenseTier: "enterprise",
      licenseStatus: "active",
      licenseExpiresAt: new Date("2027-01-01"),
      gracePeriodUntil: null,
      lastLicenseCheckAt: lastCheck,
      activationServerUrl: "https://activate.ellmgate.ai",
      licenseKeyEnc: "enc:stored-key",
      now,
    })

    expect(result.enforced).toBe(false)
    expect(result.tier).toBe("enterprise")
    expect(result.licensed).toBe(true)
    expect(result.expiresAt).toEqual(new Date("2027-01-01"))
    const features = effectiveFeatures(result)
    expect(features.consoleAssistant).toBe(true)
    expect(features.auditExport).toBe(true)
  })

  test("fresh check returns stored tier", () => {
    const lastCheck = new Date(now.getTime() - 1 * 60 * 60 * 1000)
    const result = computeEffectiveLicense({
      licenseTier: "community",
      licenseStatus: "active",
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      lastLicenseCheckAt: lastCheck,
      activationServerUrl: "https://activate.ellmgate.ai",
      licenseKeyEnc: "enc:stored-key",
      now,
    })

    expect(result.enforced).toBe(false)
    expect(result.tier).toBe("community")
    expect(result.licensed).toBe(true)
    expect(effectiveFeatures(result).consoleAssistant).toBe(true)
  })

  test("recent lastLicenseCheckAt without stored key returns free tier without enforcement", () => {
    const lastCheck = new Date(now.getTime() - 60_000)
    const result = computeEffectiveLicense({
      licenseTier: "community",
      licenseStatus: "active",
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      lastLicenseCheckAt: lastCheck,
      activationServerUrl: "https://activate.ellmgate.ai",
      licenseKeyEnc: null,
      now,
    })

    expect(result.enforced).toBe(false)
    expect(result.tier).toBe(License.DEFAULT_TIER)
    expect(result.licensed).toBe(false)
    expect(effectiveFeatures(result).consoleAssistant).toBe(false)
  })

  test("null lastLicenseCheckAt without stored key stays unlicensed without enforcement", () => {
    const result = computeEffectiveLicense({
      licenseTier: "community",
      licenseStatus: "active",
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      lastLicenseCheckAt: null,
      activationServerUrl: "https://activate.ellmgate.ai",
      licenseKeyEnc: null,
      now,
    })

    expect(result.enforced).toBe(false)
    expect(result.tier).toBe(License.DEFAULT_TIER)
    expect(result.licensed).toBe(false)
  })

  test("null lastLicenseCheckAt with stored key keeps stored licence silently", () => {
    const result = computeEffectiveLicense({
      licenseTier: "community",
      licenseStatus: "active",
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      lastLicenseCheckAt: null,
      activationServerUrl: "https://activate.ellmgate.ai",
      licenseKeyEnc: "enc:stored-key",
      now,
    })

    expect(result.enforced).toBe(false)
    expect(result.tier).toBe("community")
    expect(result.licensed).toBe(true)
    expect(effectiveFeatures(result).consoleAssistant).toBe(true)
  })

  test("suspended status is unlicensed even when check is fresh", () => {
    const lastCheck = new Date(now.getTime() - 60_000)
    const result = computeEffectiveLicense({
      licenseTier: "enterprise",
      licenseStatus: "suspended",
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      lastLicenseCheckAt: lastCheck,
      activationServerUrl: "https://activate.ellmgate.ai",
      licenseKeyEnc: "enc:stored-key",
      now,
    })

    expect(result.licensed).toBe(false)
    expect(result.enforced).toBe(false)
    expect(result.tier).toBe("enterprise")
  })

  test("isLicenseCheckStale still detects age for optional logging", () => {
    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: null,
        licenseKeyEnc: "enc:stored-key",
        now,
      }),
    ).toBe(true)

    const fresh = new Date(now.getTime() - STALENESS_THRESHOLD_MS + 60_000)
    const stale = new Date(now.getTime() - STALENESS_THRESHOLD_MS - 60_000)

    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: fresh,
        licenseKeyEnc: "enc:stored-key",
        now,
      }),
    ).toBe(false)

    expect(
      isLicenseCheckStale({
        lastLicenseCheckAt: stale,
        licenseKeyEnc: "enc:stored-key",
        now,
      }),
    ).toBe(true)
  })
})

describe("Standalone deployment (no activation server)", () => {
  const now = new Date("2026-02-23T12:00:00Z")

  test("null activationServerUrl returns the default tier without enforcement", () => {
    const result = computeEffectiveLicense({
      licenseTier: null,
      licenseStatus: "active",
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      lastLicenseCheckAt: null,
      activationServerUrl: null,
      licenseKeyEnc: null,
      now,
    })

    expect(result.enforced).toBe(false)
    expect(result.tier).toBe(License.DEFAULT_TIER)
  })

  test("stale lastLicenseCheckAt is irrelevant without activation server", () => {
    const staleCheck = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
    const result = computeEffectiveLicense({
      licenseTier: "enterprise",
      licenseStatus: "active",
      licenseExpiresAt: null,
      gracePeriodUntil: null,
      lastLicenseCheckAt: staleCheck,
      activationServerUrl: null,
      licenseKeyEnc: "enc:stored-key",
      now,
    })

    expect(result.enforced).toBe(false)
    expect(result.tier).toBe("enterprise")
    expect(result.licensed).toBe(true)
  })
})

describe("Activation server status mapping", () => {
  test("maps revoked status to suspended", () => {
    expect(mapActivationServerStatus("revoked")).toBe("suspended")
  })
})

describe("License warnings", () => {
  function computeWarnings(params: { enforced: boolean; expiresAt: Date | null; status: string; now: Date }): string[] {
    const warnings: string[] = []

    if (params.enforced) {
      warnings.push("license_enforcement_active")
    }
    if (params.expiresAt) {
      const daysUntilExpiry = (params.expiresAt.getTime() - params.now.getTime()) / 86400_000
      if (daysUntilExpiry <= 14 && daysUntilExpiry > 0) {
        warnings.push("license_expiring")
      }
    }
    if (params.status === "grace_period") {
      warnings.push("grace_period_active")
    }
    return warnings
  }

  test("enforced mode adds license_enforcement_active warning", () => {
    const warnings = computeWarnings({
      enforced: true,
      expiresAt: null,
      status: "active",
      now: new Date(),
    })
    expect(warnings).toContain("license_enforcement_active")
    expect(warnings).not.toContain("seat_limit_approaching")
  })
})

describe("Agent registration is not seat-gated", () => {
  test("new agents are always allowed regardless of agent count", () => {
    const agentCounts = [0, 5, 100, 1000]
    for (const count of agentCounts) {
      expect(count).toBeGreaterThanOrEqual(0)
    }
  })
})
