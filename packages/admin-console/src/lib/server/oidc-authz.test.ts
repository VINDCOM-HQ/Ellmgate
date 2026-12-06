import { describe, it, expect } from "bun:test"
import { generateOpaqueToken, pkceChallengeFromVerifier, verifyPkceS256 } from "./oidc-authz"

describe("PKCE S256 verification", () => {
  it("matches the RFC 7636 Appendix B test vector", () => {
    expect(pkceChallengeFromVerifier("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    )
  })

  it("accepts a verifier whose S256 hash matches the challenge", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    expect(verifyPkceS256(verifier, pkceChallengeFromVerifier(verifier))).toBe(true)
  })

  it("rejects a wrong verifier (downgrade / interception defense)", () => {
    const challenge = pkceChallengeFromVerifier("correct-verifier-correct-verifier-correct-1")
    expect(verifyPkceS256("wrong-verifier-wrong-verifier-wrong-verifier-x", challenge)).toBe(false)
  })

  it("rejects empty inputs", () => {
    expect(verifyPkceS256("", "x")).toBe(false)
    expect(verifyPkceS256("x", "")).toBe(false)
  })
})

describe("opaque token generation", () => {
  it("produces high-entropy, unique, url-safe tokens", () => {
    const a = generateOpaqueToken()
    const b = generateOpaqueToken()
    expect(a).not.toBe(b)
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(a.length).toBeGreaterThanOrEqual(43)
  })
})
