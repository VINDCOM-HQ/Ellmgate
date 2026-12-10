import { describe, expect, it } from "bun:test"
import { engineStatusFromEvent, formatResetUtc, usageBlockedNotice, usageTransition } from "./engine-status"

const license = {
  tier: "enterprise",
  licensed: true,
  features: { auditExport: true },
  expiresAt: null,
  status: "active",
  warnings: [],
  gracePeriodUntil: null,
  enforced: true,
}

describe("engineStatusFromEvent", () => {
  it("maps the engine heartbeat status including the licence", () => {
    expect(
      engineStatusFromEvent("usage.status.changed", { blocked: false, reason: null, blockedUntil: null, license }),
    ).toEqual({
      kind: "status",
      blocked: false,
      reason: null,
      until: null,
      license,
    })
  })

  it("blocks the device with the engine's revoked registration and suspended account reasons", () => {
    expect(
      engineStatusFromEvent("usage.status.changed", {
        blocked: true,
        reason: "registration_revoked",
        blockedUntil: null,
        license,
      }),
    ).toEqual({
      kind: "status",
      blocked: true,
      reason: "This device's registration was revoked. Ask your administrator to enrol it again.",
      until: null,
      license,
    })
    expect(
      engineStatusFromEvent("usage.status.changed", {
        blocked: true,
        reason: "account_suspended",
        blockedUntil: null,
        license,
      })?.reason,
    ).toBe("Your account has been suspended by your organisation.")
  })

  it("refuses an event whose licence is not a licence summary", () => {
    expect(
      engineStatusFromEvent("usage.status.changed", {
        blocked: true,
        reason: "registration_revoked",
        blockedUntil: null,
        license: { tier: "x" },
      }),
    ).toBeNull()
  })

  it("carries the RFC 3339 reset time and refuses epoch milliseconds", () => {
    expect(
      engineStatusFromEvent("usage.status.changed", {
        blocked: true,
        reason: "quota_exceeded",
        blockedUntil: "2026-08-30T00:00:00.000Z",
        license: null,
      }),
    ).toMatchObject({
      blocked: true,
      reason: "Usage limit reached. Contact your administrator to continue.",
      until: "2026-08-30T00:00:00.000Z",
    })
    expect(
      engineStatusFromEvent("usage.status.changed", {
        blocked: true,
        reason: "Daily cap",
        blockedUntil: null,
        license: null,
      }),
    ).toBeNull()
    expect(
      engineStatusFromEvent("usage.status.changed", { blocked: true, reason: null, blockedUntil: 1_788_048_000_000 }),
    ).toBeNull()
  })

  it("reads only usage.status.changed and ignores the rest", () => {
    expect(engineStatusFromEvent("usage.blocked", { reason: "Daily cap", blockedUntil: null })).toBeNull()
    expect(engineStatusFromEvent("usage.unblocked", {})).toBeNull()
    expect(engineStatusFromEvent("usage.status", { blocked: true })).toBeNull()
    expect(engineStatusFromEvent("session.turn.finished", {})).toBeNull()
  })

  it("derives blocked and unblocked transitions from successive statuses", () => {
    const status = (blocked: boolean) => ({
      kind: "status" as const,
      blocked,
      reason: null,
      until: null,
      license: null,
    })
    expect(usageTransition(undefined, status(true))).toBeNull()
    expect(usageTransition(false, status(false))).toBeNull()
    expect(usageTransition(false, status(true))).toBe("blocked")
    expect(usageTransition(true, status(false))).toBe("unblocked")
  })
})

describe("shared licence status", () => {
  it("understands a revoked licence and keeps extra licence features", () => {
    const update = engineStatusFromEvent("usage.status.changed", {
      blocked: true,
      reason: "license_not_activated",
      blockedUntil: null,
      license: { ...license, status: "revoked", features: { auditExport: false, auditTrail: true } },
    })
    expect(update).toMatchObject({
      kind: "status",
      reason: "This Ellmgate deployment has no active licence. Contact your administrator.",
      license: { status: "revoked", features: { auditTrail: true } },
    })
  })
})

describe("usageBlockedNotice", () => {
  it("names the reason and reset", () => {
    expect(usageBlockedNotice("Daily cap reached.", "2026-08-30T00:00:00.000Z")).toBe(
      "Ellmgate: Daily cap reached. Resets 2026-08-30 00:00 UTC.",
    )
    expect(usageBlockedNotice(null, null)).toBe(
      "Ellmgate: Usage limit reached. Contact your administrator to continue.",
    )
    expect(formatResetUtc("garbage")).toBe("garbage")
  })
})
