import { describe, expect, it } from "bun:test"
import {
  BLOCKED_FALLBACK_MESSAGE,
  blockedOverlayMessage,
  blockedResetLabel,
  isEngineHeartbeatUnauthorized,
  licenseStatusFromEngineEvent,
} from "./engine-account-status"

describe("licenseStatusFromEngineEvent", () => {
  it("maps the engine heartbeat status with licence and reset", () => {
    expect(
      licenseStatusFromEngineEvent("usage.status.changed", {
        blocked: true,
        reason: "quota_exceeded",
        blockedUntil: "2026-08-30T00:00:00.000Z",
        license: { features: { auditExport: true } },
      }),
    ).toEqual({
      blocked: true,
      reason: "Usage limit reached. Contact your administrator to continue.",
      until: "2026-08-30T00:00:00.000Z",
      license: { features: { auditExport: true } },
    })
  })

  it("blocks the device with the engine's revoked registration and suspended account reasons", () => {
    expect(
      licenseStatusFromEngineEvent("usage.status.changed", { blocked: true, reason: "registration_revoked" }),
    ).toEqual({
      blocked: true,
      reason: "This device's registration was revoked. Ask your administrator to enrol it again.",
      until: null,
      license: null,
    })
    expect(
      licenseStatusFromEngineEvent("usage.status.changed", { blocked: true, reason: "account_suspended" }),
    ).toEqual({
      blocked: true,
      reason: "Your account has been suspended by your organisation.",
      until: null,
      license: null,
    })
  })

  it("reads blocked and unblocked transitions only from usage.status.changed", () => {
    expect(licenseStatusFromEngineEvent("usage.status.changed", { blocked: false })).toEqual({
      blocked: false,
      reason: null,
      until: null,
      license: null,
    })
    expect(licenseStatusFromEngineEvent("usage.blocked", { reason: "", blockedUntil: null })).toBeNull()
    expect(licenseStatusFromEngineEvent("usage.unblocked", {})).toBeNull()
  })

  it("ignores unrelated or malformed events", () => {
    expect(licenseStatusFromEngineEvent("settings.changed", {})).toBeNull()
    expect(licenseStatusFromEngineEvent("usage.status.changed", { blocked: "yes" })).toBeNull()
    expect(
      licenseStatusFromEngineEvent("usage.status.changed", { blocked: true, reason: "Daily token limit reached" }),
    ).toBeNull()
    expect(licenseStatusFromEngineEvent("usage.status.changed", { blocked: true, blockedUntil: "soon" })).toBeNull()
    expect(
      licenseStatusFromEngineEvent("usage.status.changed", { blocked: true, blockedUntil: 1_788_048_000_000 }),
    ).toBeNull()
  })
})

describe("blocked overlay copy", () => {
  it("never falls back to licence wording", () => {
    expect(blockedOverlayMessage(null)).toBe(BLOCKED_FALLBACK_MESSAGE)
    expect(BLOCKED_FALLBACK_MESSAGE.toLowerCase()).not.toContain("license")
    expect(blockedOverlayMessage('Daily token limit "Team cap" exceeded')).toBe('Daily token limit "Team cap" exceeded')
  })

  it("formats the reset time when known", () => {
    expect(blockedResetLabel("2026-08-30T00:00:00Z", { locale: "en-AU", timeZone: "UTC" })).toBe(
      `Resets ${new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date("2026-08-30T00:00:00Z"))}.`,
    )
    expect(blockedResetLabel(null)).toBeNull()
    expect(blockedResetLabel("not a date")).toBeNull()
  })
})

describe("engine heartbeat rejection", () => {
  it("recognises only the engine heartbeat refusal event", () => {
    expect(isEngineHeartbeatUnauthorized("console.heartbeat.refused")).toBe(true)
    expect(isEngineHeartbeatUnauthorized("usage.status.changed")).toBe(false)
    expect(licenseStatusFromEngineEvent("console.heartbeat.refused", {})).toBeNull()
  })
})
