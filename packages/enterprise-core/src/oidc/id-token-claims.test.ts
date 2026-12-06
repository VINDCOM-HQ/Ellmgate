import { describe, expect, it } from "bun:test"
import path from "node:path"
import { IdTokenClaims } from "./id-token-claims"

type SharedCase = {
  name: string
  expect: {
    issuer: string
    clientId: string
    tenant?: string
    now: number
    authenticatedAfter?: number
  }
  claims: Record<string, unknown>
  outcome: "ok" | IdTokenClaims.Refusal
}

const fixture = (await Bun.file(
  path.join(import.meta.dir, "../../../platform-core/test/fixtures/auth/id-token-claims.json"),
).json()) as { cases: SharedCase[] }

const token = (claims: Record<string, unknown>) =>
  [
    Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "sig",
  ].join(".")

const expectations = (shared: SharedCase["expect"]): IdTokenClaims.Expectations => ({
  issuer: shared.issuer,
  clientId: shared.clientId,
  tenant: shared.tenant,
  nowSecs: shared.now,
  authenticatedAfterSecs: shared.authenticatedAfter,
})

describe("IdTokenClaims.verify", () => {
  it("agrees with the Rust checks on every shared case", () => {
    expect(fixture.cases.length).toBeGreaterThan(20)
    for (const shared of fixture.cases) {
      const verdict = IdTokenClaims.verify(token(shared.claims), expectations(shared.expect))
      const outcome = verdict.ok ? "ok" : verdict.reason
      expect({ name: shared.name, outcome }).toEqual({ name: shared.name, outcome: shared.outcome })
    }
  })

  it("refuses a missing or unreadable token as a mismatch", () => {
    const expected = expectations({ issuer: "https://idp.example", clientId: "agent", now: 1_800_000_000 })
    for (const raw of [undefined, "", "garbage", "a.%%%.c", "a.bm90LWpzb24.c"]) {
      expect(IdTokenClaims.verify(raw, expected)).toEqual({ ok: false, reason: "mismatched" })
    }
  })
})

describe("IdTokenClaims.assertValid", () => {
  const expected = expectations({ issuer: "https://idp.example", clientId: "agent", now: 1_800_000_000 })

  it("passes a valid token", () => {
    expect(() =>
      IdTokenClaims.assertValid(token({ iss: "https://idp.example", aud: "agent", exp: 1_800_000_600 }), expected),
    ).not.toThrow()
  })

  it("throws a refusal carrying the same message as the Rust clients", () => {
    try {
      IdTokenClaims.assertValid(token({ iss: "https://evil.example", aud: "agent", exp: 1_800_000_600 }), expected)
      throw new Error("expected a refusal")
    } catch (error) {
      expect(error).toBeInstanceOf(IdTokenClaims.Refused)
      expect((error as IdTokenClaims.Refused).reason).toBe("not_for_this_app")
      expect((error as Error).message).toBe("The identity provider issued a token that is not valid for this app")
    }
  })
})

describe("IdTokenClaims.nonceMatches", () => {
  it("requires the token to echo a non-empty nonce", () => {
    expect(IdTokenClaims.nonceMatches(token({ nonce: "n0nce" }), "n0nce")).toBe(true)
    expect(IdTokenClaims.nonceMatches(token({ nonce: "other" }), "n0nce")).toBe(false)
    expect(IdTokenClaims.nonceMatches(token({ nonce: "" }), "")).toBe(false)
    expect(IdTokenClaims.nonceMatches(token({}), "n0nce")).toBe(false)
    expect(IdTokenClaims.nonceMatches(undefined, "n0nce")).toBe(false)
  })
})

describe("IdTokenClaims.assertRefreshed", () => {
  const issuer = "https://idp.example.com"
  const clientId = "agent-client"
  const now = 1_800_000_000
  const expected: IdTokenClaims.Expectations = { issuer, clientId, nowSecs: now }
  const claims = (extra: Record<string, unknown>) =>
    token({ iss: issuer, aud: clientId, sub: "user-1", exp: now + 600, ...extra })

  it("accepts a refreshed token for the same subject", () => {
    expect(() => IdTokenClaims.assertRefreshed(claims({}), claims({ exp: now - 10 }), expected)).not.toThrow()
  })

  it("refuses a refreshed token for another subject", () => {
    expect(() => IdTokenClaims.assertRefreshed(claims({ sub: "user-2" }), claims({}), expected)).toThrow(
      IdTokenClaims.Refused,
    )
  })

  it("refuses a refreshed token with no subject", () => {
    expect(() => IdTokenClaims.assertRefreshed(claims({ sub: undefined }), claims({}), expected)).toThrow(
      IdTokenClaims.Refused,
    )
  })

  it("refuses a refreshed token issued for another client", () => {
    expect(() => IdTokenClaims.assertRefreshed(claims({ aud: "other" }), claims({}), expected)).toThrow(
      IdTokenClaims.Refused,
    )
  })

  it("refuses an expired refreshed token", () => {
    expect(() => IdTokenClaims.assertRefreshed(claims({ exp: now - 120 }), claims({}), expected)).toThrow(
      IdTokenClaims.Refused,
    )
  })
})
