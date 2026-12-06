import { describe, it, expect } from "bun:test"
import {
  DEFAULT_WINDOW_MINUTES,
  MAX_WINDOW_MINUTES,
  MIN_WINDOW_MINUTES,
  evaluateArmStepUp,
  isBreakGlassGrantActive,
  resolveBreakGlassWindowMs,
} from "./rls-break-glass-policy"

describe("evaluateArmStepUp", () => {
  it("requires a password for a local owner", () => {
    const err = evaluateArmStepUp({ authSource: "local", passwordProvided: false, passwordValid: false, hasMfa: false })
    expect(err).toEqual({
      status: 403,
      code: "reauthentication_required",
      message: "Password re-authentication is required to arm RLS break-glass",
    })
  })

  it("rejects a local owner with a wrong password", () => {
    const err = evaluateArmStepUp({ authSource: "local", passwordProvided: true, passwordValid: false, hasMfa: false })
    expect(err).toEqual({ status: 403, code: "reauthentication_failed", message: "Re-authentication failed" })
  })

  it("allows a local owner with a correct password", () => {
    const err = evaluateArmStepUp({ authSource: "local", passwordProvided: true, passwordValid: true, hasMfa: false })
    expect(err).toBeNull()
  })

  it("ignores MFA for a local owner (password is the local step-up)", () => {
    const err = evaluateArmStepUp({ authSource: "local", passwordProvided: false, passwordValid: false, hasMfa: true })
    expect(err?.code).toBe("reauthentication_required")
  })

  it("requires MFA for an SSO owner", () => {
    const err = evaluateArmStepUp({ authSource: "oidc", passwordProvided: false, passwordValid: false, hasMfa: false })
    expect(err).toEqual({
      status: 403,
      code: "mfa_required",
      message: "Multi-factor authentication is required to arm RLS break-glass",
    })
  })

  it("allows an SSO owner whose session has MFA", () => {
    const err = evaluateArmStepUp({ authSource: "oidc", passwordProvided: false, passwordValid: false, hasMfa: true })
    expect(err).toBeNull()
  })

  it("does not let an SSO owner substitute a password for MFA", () => {
    const err = evaluateArmStepUp({ authSource: "oidc", passwordProvided: true, passwordValid: true, hasMfa: false })
    expect(err?.status).toBe(403)
  })
})

describe("resolveBreakGlassWindowMs", () => {
  it("defaults to 60 minutes", () => {
    expect(resolveBreakGlassWindowMs(undefined)).toBe(DEFAULT_WINDOW_MINUTES * 60_000)
  })

  it("clamps below the minimum", () => {
    expect(resolveBreakGlassWindowMs("1")).toBe(MIN_WINDOW_MINUTES * 60_000)
  })

  it("clamps above the maximum", () => {
    expect(resolveBreakGlassWindowMs("100000")).toBe(MAX_WINDOW_MINUTES * 60_000)
  })

  it("honors a valid override", () => {
    expect(resolveBreakGlassWindowMs("30")).toBe(30 * 60_000)
  })

  it("falls back to default on garbage", () => {
    expect(resolveBreakGlassWindowMs("not-a-number")).toBe(DEFAULT_WINDOW_MINUTES * 60_000)
  })
})

describe("isBreakGlassGrantActive", () => {
  it("is inactive when unset", () => {
    expect(isBreakGlassGrantActive(undefined, 1000)).toBe(false)
  })

  it("is active before expiry", () => {
    expect(isBreakGlassGrantActive(2000, 1000)).toBe(true)
  })

  it("is inactive at/after expiry", () => {
    expect(isBreakGlassGrantActive(1000, 1000)).toBe(false)
    expect(isBreakGlassGrantActive(1000, 1500)).toBe(false)
  })
})
