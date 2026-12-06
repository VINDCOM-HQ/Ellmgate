import { describe, expect, test } from "bun:test"
import { evaluateOwnerStepUp, ssoAuthenticatedAtMs, SSO_REAUTH_MAX_AGE_MS } from "./step-up"

const NOW = Date.UTC(2026, 9, 17, 12, 0, 0)

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none" })}.${encode(claims)}.sig`
}

describe("owner step-up for recovery key actions", () => {
  test("local accounts must re-enter a valid password", () => {
    expect(
      evaluateOwnerStepUp({
        authSource: "local",
        passwordProvided: false,
        passwordValid: false,
        authenticatedAtMs: null,
        nowMs: NOW,
      }),
    ).toMatchObject({ status: 400, code: "password_required" })
    expect(
      evaluateOwnerStepUp({
        authSource: "local",
        passwordProvided: true,
        passwordValid: false,
        authenticatedAtMs: null,
        nowMs: NOW,
      }),
    ).toMatchObject({ status: 403, code: "reauth_failed" })
    expect(
      evaluateOwnerStepUp({
        authSource: "local",
        passwordProvided: true,
        passwordValid: true,
        authenticatedAtMs: null,
        nowMs: NOW,
      }),
    ).toBeNull()
  })

  test("local accounts cannot skip the password with a fresh session", () => {
    expect(
      evaluateOwnerStepUp({
        authSource: "local",
        passwordProvided: false,
        passwordValid: false,
        authenticatedAtMs: NOW,
        nowMs: NOW,
      }),
    ).not.toBeNull()
  })

  test("SSO accounts must have authenticated within five minutes", () => {
    const fresh = NOW - SSO_REAUTH_MAX_AGE_MS + 1_000
    const stale = NOW - SSO_REAUTH_MAX_AGE_MS - 1_000
    expect(
      evaluateOwnerStepUp({
        authSource: "sso",
        passwordProvided: false,
        passwordValid: false,
        authenticatedAtMs: fresh,
        nowMs: NOW,
      }),
    ).toBeNull()
    expect(
      evaluateOwnerStepUp({
        authSource: "sso",
        passwordProvided: false,
        passwordValid: false,
        authenticatedAtMs: stale,
        nowMs: NOW,
      }),
    ).toMatchObject({ status: 403, code: "reauth_required" })
    expect(
      evaluateOwnerStepUp({
        authSource: "sso",
        passwordProvided: false,
        passwordValid: false,
        authenticatedAtMs: null,
        nowMs: NOW,
      }),
    ).toMatchObject({ status: 403, code: "reauth_required" })
  })

  test("an authentication time in the future is not accepted as fresh", () => {
    expect(
      evaluateOwnerStepUp({
        authSource: "sso",
        passwordProvided: false,
        passwordValid: false,
        authenticatedAtMs: NOW + 10 * 60 * 1000,
        nowMs: NOW,
      }),
    ).toMatchObject({ code: "reauth_required" })
  })

  test("a password does not stand in for SSO re-authentication", () => {
    expect(
      evaluateOwnerStepUp({
        authSource: "sso",
        passwordProvided: true,
        passwordValid: true,
        authenticatedAtMs: null,
        nowMs: NOW,
      }),
    ).toMatchObject({ code: "reauth_required" })
  })
})

describe("SSO authentication time", () => {
  test("prefers the id token auth_time claim", () => {
    const authTime = Math.floor(NOW / 1000) - 60
    expect(ssoAuthenticatedAtMs({ idpToken: jwt({ auth_time: authTime }), createdAt: NOW - 3_600_000 })).toBe(
      authTime * 1000,
    )
  })

  test("falls back to the session creation time when the token has no auth_time", () => {
    expect(ssoAuthenticatedAtMs({ idpToken: jwt({ sub: "x" }), createdAt: NOW - 1000 })).toBe(NOW - 1000)
    expect(ssoAuthenticatedAtMs({ idpToken: "not-a-jwt", createdAt: NOW - 1000 })).toBe(NOW - 1000)
  })

  test("ignores a non-numeric auth_time", () => {
    expect(ssoAuthenticatedAtMs({ idpToken: jwt({ auth_time: "now" }), createdAt: NOW - 5 })).toBe(NOW - 5)
  })
})
