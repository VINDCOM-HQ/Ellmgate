import { describe, expect, test } from "bun:test"
import { CredentialCheck, CredentialEpoch } from "./credential-epoch"

const EPOCH = new Date("2026-10-22T05:00:01.000Z")
const EPOCH_SECONDS = EPOCH.getTime() / 1000

function state(
  overrides: Partial<{ credentialVersion: number; tokensValidAfter: Date | null; enabled: boolean }> = {},
) {
  return { credentialVersion: 3, tokensValidAfter: EPOCH, enabled: true, ...overrides }
}

describe("CredentialCheck.consoleCredential", () => {
  test("a credential stamped with the current version is current", () => {
    expect(CredentialCheck.consoleCredential(state(), 3, "local")).toBe("current")
  })

  test("a credential stamped before the latest bump is stale, whatever its timestamps say", () => {
    expect(CredentialCheck.consoleCredential(state(), 2, "local")).toBe("stale")
  })

  test("a credential with no version counts as version zero", () => {
    const unchanged = state({ credentialVersion: 0, tokensValidAfter: null })
    expect(CredentialCheck.consoleCredential(unchanged, undefined, "local")).toBe("current")
    expect(CredentialCheck.consoleCredential(state({ credentialVersion: 1 }), undefined, "local")).toBe("stale")
  })

  test("an unversioned credential from before the upgrade is judged by its timestamp against the epoch", () => {
    const legacy = state({ credentialVersion: 0 })
    expect(CredentialCheck.consoleCredential(legacy, undefined, "local", EPOCH_SECONDS - 0.001)).toBe("stale")
    expect(CredentialCheck.consoleCredential(legacy, undefined, "oidc", EPOCH_SECONDS - 1)).toBe("stale")
    expect(CredentialCheck.consoleCredential(legacy, undefined, "local", EPOCH_SECONDS)).toBe("current")
    expect(CredentialCheck.consoleCredential(legacy, undefined, "local", EPOCH_SECONDS + 60)).toBe("current")
  })

  test("an unversioned credential without a timestamp is stale once an epoch exists", () => {
    expect(CredentialCheck.consoleCredential(state({ credentialVersion: 0 }), undefined, "local")).toBe("stale")
  })

  test("a versioned credential ignores the timestamp rule", () => {
    const legacy = state({ credentialVersion: 0 })
    expect(CredentialCheck.consoleCredential(legacy, 0, "local", EPOCH_SECONDS - 3600)).toBe("current")
  })

  test("a disabled user is refused even with a current version", () => {
    expect(CredentialCheck.consoleCredential(state({ enabled: false }), 3, "local")).toBe("disabled")
  })

  test("a missing user row is refused in local mode and left to provisioning with an identity provider", () => {
    expect(CredentialCheck.consoleCredential(null, 0, "local")).toBe("unknown-user")
    expect(CredentialCheck.consoleCredential(null, 0, "oidc")).toBe("current")
  })
})

describe("CredentialCheck.idpCredential", () => {
  test("an IdP token issued before the rounded-up epoch second is stale", () => {
    expect(CredentialCheck.idpCredential(state(), EPOCH_SECONDS - 1)).toBe("stale")
  })

  test("an IdP token issued in the epoch second or later is current", () => {
    expect(CredentialCheck.idpCredential(state(), EPOCH_SECONDS)).toBe("current")
    expect(CredentialCheck.idpCredential(state(), EPOCH_SECONDS + 9)).toBe("current")
  })

  test("an IdP token for a disabled user is refused", () => {
    expect(CredentialCheck.idpCredential(state({ enabled: false }), EPOCH_SECONDS + 9)).toBe("disabled")
  })

  test("no epoch and no row both admit the token", () => {
    expect(CredentialCheck.idpCredential(state({ tokensValidAfter: null }), undefined)).toBe("current")
    expect(CredentialCheck.idpCredential(null, undefined)).toBe("current")
  })

  test("a token with no iat is stale once an epoch exists", () => {
    expect(CredentialCheck.idpCredential(state(), undefined)).toBe("stale")
  })
})

describe("CredentialCheck.issuedBeforeEpoch", () => {
  test("compares the issue time with the epoch second without flooring", () => {
    expect(CredentialCheck.issuedBeforeEpoch(EPOCH, EPOCH_SECONDS - 1)).toBe(true)
    expect(CredentialCheck.issuedBeforeEpoch(EPOCH, EPOCH_SECONDS)).toBe(false)
    expect(CredentialCheck.issuedBeforeEpoch(null, undefined)).toBe(false)
    expect(CredentialCheck.issuedBeforeEpoch(EPOCH, undefined)).toBe(true)
  })
})

describe("CredentialEpoch.revocationAuditDetails", () => {
  test("records counts, the version and the epoch", () => {
    expect(
      CredentialEpoch.revocationAuditDetails(
        { sessionsRevoked: 2, refreshTokensRevoked: 3 },
        { credentialVersion: 4, tokensValidAfter: EPOCH },
      ),
    ).toEqual({
      sessionsRevoked: 2,
      refreshTokensRevoked: 3,
      credentialVersion: 4,
      tokensValidAfter: EPOCH.toISOString(),
    })
  })

  test("flags each purge that failed", () => {
    expect(
      CredentialEpoch.revocationAuditDetails(
        { sessionsRevoked: null, refreshTokensRevoked: null },
        { credentialVersion: 1, tokensValidAfter: null },
      ),
    ).toEqual({
      sessionsRevoked: 0,
      sessionRevocationFailed: true,
      refreshTokensRevoked: 0,
      refreshTokenRevocationFailed: true,
      credentialVersion: 1,
      tokensValidAfter: null,
    })
  })
})
