import { describe, expect, it } from "bun:test"
import { createPublicKey, verify } from "node:crypto"
import {
  ENTITLEMENT_FEATURES,
  ENTITLEMENT_MODULES,
  generateEntitlementKeyPair,
  mintEntitlement,
  NO_GRANTS,
  parseGrants,
} from "./entitlement"

describe("mintEntitlement", () => {
  it("signs the base64url payload string with Ed25519 so the pinned public key verifies it", () => {
    const keys = generateEntitlementKeyPair()
    const now = Date.parse("2026-11-27T00:00:00.000Z")
    const minted = mintEntitlement({
      privateKeyPem: keys.privateKeyPem,
      tenantId: "11111111-2222-4333-8444-555555555555",
      now,
      kid: "k",
    })
    const ok = verify(
      null,
      Buffer.from(minted.token.payload, "utf8"),
      createPublicKey(keys.publicKeyPem),
      Buffer.from(minted.token.signature, "base64url"),
    )
    expect(ok).toBe(true)
    const claims = JSON.parse(Buffer.from(minted.token.payload, "base64url").toString("utf8"))
    expect(claims.v).toBe(1)
    expect(claims.tier).toBe("enterprise")
    for (const feature of ENTITLEMENT_FEATURES) expect(claims.features[feature]).toBe(true)
    expect(Date.parse(claims.issuedAt)).toBeLessThan(now)
    expect(minted.expiresAt).toMatch(/Z$/)
    expect(minted.token.payload).not.toContain("=")
  })

  it("adds pack grants to the Enterprise tier only, after the base features and modules", () => {
    const keys = generateEntitlementKeyPair()
    const grants = { features: ["extraFeature", "advisor"], modules: ["extra-module"] }
    const claimsFor = (tier: "community" | "enterprise") =>
      JSON.parse(
        Buffer.from(
          mintEntitlement({
            privateKeyPem: keys.privateKeyPem,
            tenantId: "11111111-2222-4333-8444-555555555555",
            now: Date.now(),
            kid: "k",
            tier,
            grants,
          }).token.payload,
          "base64url",
        ).toString("utf8"),
      )
    expect(claimsFor("enterprise").modules).toEqual([...ENTITLEMENT_MODULES, "extra-module"])
    expect(Object.keys(claimsFor("enterprise").features)).toEqual([...ENTITLEMENT_FEATURES, "extraFeature"])
    expect(claimsFor("enterprise").features.extraFeature).toBe(true)
    expect(claimsFor("community").modules).toEqual([])
    expect(claimsFor("community").features.extraFeature).toBe(false)
  })

  it("parses grants from the activation server environment and refuses malformed names", () => {
    expect(parseGrants(undefined)).toEqual(NO_GRANTS)
    expect(parseGrants('{"features":["extraFeature"]}')).toEqual({ features: ["extraFeature"], modules: [] })
    expect(() => parseGrants('{"features":["Bad Name"]}')).toThrow()
    expect(() => parseGrants('{"features":[],"other":1}')).toThrow()
  })

  it("exports an SPKI public key PEM the gateway accepts", () => {
    expect(generateEntitlementKeyPair().publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----/)
  })
})
