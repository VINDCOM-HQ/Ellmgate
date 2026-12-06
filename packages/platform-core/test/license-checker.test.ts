import { describe, expect, test, beforeEach } from "bun:test"
import { LicenseChecker } from "../src/usage/license-checker"

describe("LicenseChecker", () => {
  beforeEach(() => {
    LicenseChecker.reset()
  })

  test("updateFromHeartbeat stores tier and features", () => {
    LicenseChecker.updateFromHeartbeat({
      tier: "community",
      licensed: true,
      features: { consoleAssistant: true },
      expiresAt: null,
      status: "active",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
    })

    expect(LicenseChecker.getTier()).toBe("community")
    expect(LicenseChecker.hasFeature("consoleAssistant")).toBe(true)
    expect(LicenseChecker.hasFeature("auditExport")).toBe(false)
  })

  test("enterprise tier exposes all features", () => {
    LicenseChecker.updateFromHeartbeat({
      tier: "enterprise",
      licensed: true,
      features: {
        consoleAssistant: true,
        auditExport: true,
        customModels: true,
      },
      expiresAt: "2027-01-01T00:00:00Z",
      status: "active",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
    })

    expect(LicenseChecker.hasFeature("auditExport")).toBe(true)
    expect(LicenseChecker.isBlocked()).toBe(false)
  })

  test("expired status blocks agent", () => {
    LicenseChecker.updateFromHeartbeat({
      tier: "enterprise",
      licensed: true,
      features: {},
      expiresAt: "2025-01-01T00:00:00Z",
      status: "expired",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
    })

    expect(LicenseChecker.isBlocked()).toBe(true)
    expect(LicenseChecker.getBlockedReason()).toBe("license_expired")
  })

  test("grace period shows warning message", () => {
    const graceUntil = new Date(Date.now() + 3 * 86400_000).toISOString()
    LicenseChecker.updateFromHeartbeat({
      tier: "enterprise",
      licensed: true,
      features: {},
      expiresAt: null,
      status: "grace_period",
      warnings: ["grace_period_active"],
      gracePeriodUntil: graceUntil,
      enforced: false,
    })

    const message = LicenseChecker.getWarningMessage()
    expect(message).toContain("Grace period")
  })

  test("license_expiring warning shows days remaining", () => {
    const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString()
    LicenseChecker.updateFromHeartbeat({
      tier: "community",
      licensed: true,
      features: { consoleAssistant: true },
      expiresAt,
      status: "active",
      warnings: ["license_expiring"],
      gracePeriodUntil: null,
      enforced: false,
    })

    const message = LicenseChecker.getWarningMessage()
    expect(message).toContain("expires in")
  })

  test("unactivated deployment blocks the agent (fail closed)", () => {
    LicenseChecker.updateFromHeartbeat({
      tier: "community",
      licensed: false,
      features: {},
      expiresAt: null,
      status: "active",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
    })

    expect(LicenseChecker.isBlocked()).toBe(true)
    expect(LicenseChecker.getBlockedReason()).toBe("license_not_activated")
  })

  test("default state fails open (not blocked until a heartbeat confirms unlicensed)", () => {
    expect(LicenseChecker.isBlocked()).toBe(false)
    expect(LicenseChecker.getBlockedReason()).toBeNull()
  })

  test("suspended status blocks agent", () => {
    LicenseChecker.updateFromHeartbeat({
      tier: "enterprise",
      licensed: true,
      features: {},
      expiresAt: null,
      status: "suspended",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
    })

    expect(LicenseChecker.isBlocked()).toBe(true)
    expect(LicenseChecker.getBlockedReason()).toBe("license_suspended")
  })

  test("revoked status blocks agent with revoked wording", () => {
    LicenseChecker.updateFromHeartbeat({
      tier: "enterprise",
      licensed: true,
      features: {},
      expiresAt: null,
      status: "revoked",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
    })

    expect(LicenseChecker.isBlocked()).toBe(true)
    expect(LicenseChecker.getBlockedReason()).toBe("license_revoked")
  })

  test("reset clears state", () => {
    LicenseChecker.updateFromHeartbeat({
      tier: "enterprise",
      licensed: true,
      features: { auditExport: true },
      expiresAt: null,
      status: "active",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
    })

    LicenseChecker.reset()
    expect(LicenseChecker.getTier()).toBe("community")
    expect(LicenseChecker.getFeatures()).toEqual({})
    expect(LicenseChecker.isBlocked()).toBe(false)
  })
})
