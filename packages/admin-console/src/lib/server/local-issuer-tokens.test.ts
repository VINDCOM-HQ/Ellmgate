import { describe, it, expect } from "bun:test"
import { LocalTokens } from "./local-issuer-tokens"

const ISSUER = "https://console.test"
const NOW = 1_800_000_000

const subject = {
  issuer: ISSUER,
  subject: "8b0d1c3e-0000-4000-8000-000000000001",
  tenantId: "tenant-1",
  groups: ["local_admin_group"],
  email: "owner@corp.example",
  clientId: "ellmgate-tui",
  authTime: NOW - 30,
  ttlSeconds: 900,
}

describe("LocalTokens", () => {
  it("builds an RFC 9068 access token for the Ellmgate API audience", () => {
    const claims = LocalTokens.accessClaims({ ...subject, credentialVersion: 3 }, NOW, "jti-1")
    expect(claims).toEqual({
      iss: ISSUER,
      sub: subject.subject,
      tid: "tenant-1",
      groups: ["local_admin_group"],
      email: "owner@corp.example",
      auth_time: NOW - 30,
      aud: LocalTokens.API_AUDIENCE,
      client_id: "ellmgate-tui",
      scope: LocalTokens.DEFAULT_SCOPE,
      jti: "jti-1",
      cv: 3,
      iat: NOW,
      exp: NOW + 900,
    })
    expect(claims).not.toHaveProperty("nonce")
    expect(claims).not.toHaveProperty("azp")
  })

  it("builds an ID token addressed to the client, with the nonce only when one was sent", () => {
    const claims = LocalTokens.idClaims({ ...subject, nonce: "n-1" }, NOW)
    expect(claims.aud).toBe("ellmgate-tui")
    expect(claims.azp).toBe("ellmgate-tui")
    expect(claims.nonce).toBe("n-1")
    expect(claims).not.toHaveProperty("client_id")
    expect(claims).not.toHaveProperty("scope")
    expect(LocalTokens.idClaims(subject, NOW)).not.toHaveProperty("nonce")
  })

  it("admits its own access token claims", () => {
    const claims = LocalTokens.accessClaims({ ...subject, credentialVersion: 1 }, NOW, "jti-2")
    expect(LocalTokens.admitAccessClaims(claims, ISSUER, NOW + 1)).toEqual({
      sub: subject.subject,
      tid: "tenant-1",
      groups: ["local_admin_group"],
      email: "owner@corp.example",
      clientId: "ellmgate-tui",
      cv: 1,
    })
  })

  it("refuses an ID token presented as an access token", () => {
    const idToken = LocalTokens.idClaims(subject, NOW)
    expect(() => LocalTokens.admitAccessClaims(idToken, ISSUER, NOW + 1)).toThrow("malformed access token claims")
  })

  it("refuses a foreign issuer, an expired token and one issued in the future", () => {
    const claims = LocalTokens.accessClaims({ ...subject, credentialVersion: 0 }, NOW, "jti-3")
    expect(() => LocalTokens.admitAccessClaims(claims, "https://other.test", NOW)).toThrow("untrusted issuer")
    expect(() => LocalTokens.admitAccessClaims(claims, ISSUER, NOW + 901)).toThrow("token expired")
    expect(() => LocalTokens.admitAccessClaims(claims, ISSUER, NOW - 61)).toThrow("token issued in the future")
  })

  it("refuses an access token without a credential version or a token id", () => {
    const { cv: _cv, ...withoutVersion } = LocalTokens.accessClaims({ ...subject, credentialVersion: 0 }, NOW, "j")
    expect(() => LocalTokens.admitAccessClaims(withoutVersion, ISSUER, NOW)).toThrow()
    const { jti: _jti, ...withoutId } = LocalTokens.accessClaims({ ...subject, credentialVersion: 0 }, NOW, "j")
    expect(() => LocalTokens.admitAccessClaims(withoutId, ISSUER, NOW)).toThrow()
  })

  it("keeps a requested scope made only of supported values and refuses any other", () => {
    expect(LocalTokens.normaliseScope(undefined)).toBe(LocalTokens.DEFAULT_SCOPE)
    expect(LocalTokens.normaliseScope("  ")).toBe(LocalTokens.DEFAULT_SCOPE)
    expect(LocalTokens.normaliseScope("openid email email offline_access")).toBe("openid email offline_access")
    expect(LocalTokens.normaliseScope("openid admin")).toBeNull()
    expect(LocalTokens.normaliseScope("openid\temail")).toBeNull()
  })
})
