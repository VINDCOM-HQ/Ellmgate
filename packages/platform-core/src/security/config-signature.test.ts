import { describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import vectors from "./config-signature-fixtures/vectors.json"

const k1 = vectors.keys.k1
const k2 = vectors.keys.k2
const k3 = vectors.keys.k3
const now = vectors.iat + 10
const anchorK1: ConfigSignature.TrustAnchor = { v: 1, tenantId: vectors.tenantId, keys: [k1] }

function base(overrides: Partial<ConfigSignature.VerifyInput> = {}): ConfigSignature.VerifyInput {
  return {
    header: vectors.headers.config,
    rawBody: vectors.configBody,
    typ: "config",
    anchor: anchorK1,
    expectedNonce: vectors.nonce,
    expectedUserId: vectors.userId,
    nowSeconds: now,
    ...overrides,
  }
}

describe("ConfigSignature frozen vectors", () => {
  test("a config signed by the pinned key verifies", async () => {
    const result = await ConfigSignature.verify(base())
    expect(result.ok).toBe(true)
  })

  test("a forged config signed by any other key is rejected", async () => {
    expect(await ConfigSignature.verify(base({ header: vectors.headers.forged }))).toEqual({
      ok: false,
      reason: "unknown-key",
    })
    expect(await ConfigSignature.verify(base({ header: vectors.headers.forgedClaimingK1 }))).toEqual({
      ok: false,
      reason: "bad-signature",
    })
  })

  test("a body-supplied key is ignored once a key is pinned", async () => {
    const result = await ConfigSignature.verify(base({ header: vectors.headers.forged, firstUseKey: k3 }))
    expect(result).toEqual({ ok: false, reason: "unknown-key" })
  })

  test("first use pins only the bootstrap key that signed the response", async () => {
    const result = await ConfigSignature.verify({
      header: vectors.headers.bootstrap,
      rawBody: vectors.bootstrapBody,
      typ: "bootstrap",
      anchor: null,
      firstUseKey: k1,
      expectedNonce: vectors.nonce,
      nowSeconds: now,
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.pinnedNow).toBe(true)
      expect(result.anchor).toEqual({ v: 1, tenantId: vectors.tenantId, keys: [k1], userId: vectors.userId })
    }
  })

  test("first use refuses a key whose id does not match its bytes", async () => {
    const result = await ConfigSignature.verify({
      header: vectors.headers.bootstrap,
      rawBody: vectors.bootstrapBody,
      typ: "bootstrap",
      anchor: null,
      firstUseKey: { kid: k2.kid, publicKey: k1.publicKey },
      nowSeconds: now,
    })
    expect(result).toEqual({ ok: false, reason: "no-trust-anchor" })
  })

  test("config polls never pin on first use", async () => {
    const result = await ConfigSignature.verify(base({ anchor: null, firstUseKey: k1 }))
    expect(result).toEqual({ ok: false, reason: "no-trust-anchor" })
  })

  test("expired signatures are rejected after the skew window", async () => {
    const expired = vectors.iat + ConfigSignature.DEFAULT_TTL_SECONDS + ConfigSignature.CLOCK_SKEW_SECONDS + 1
    expect(await ConfigSignature.verify(base({ nowSeconds: expired }))).toEqual({ ok: false, reason: "expired" })
    const withinSkew = vectors.iat + ConfigSignature.DEFAULT_TTL_SECONDS + ConfigSignature.CLOCK_SKEW_SECONDS
    expect((await ConfigSignature.verify(base({ nowSeconds: withinSkew }))).ok).toBe(true)
  })

  test("signatures from the future are rejected beyond the skew window", async () => {
    const early = vectors.iat - ConfigSignature.CLOCK_SKEW_SECONDS - 1
    expect(await ConfigSignature.verify(base({ nowSeconds: early }))).toEqual({ ok: false, reason: "not-yet-valid" })
  })

  test("replay to another user is rejected", async () => {
    const result = await ConfigSignature.verify(base({ expectedUserId: "33333333-3333-4333-8333-333333333333" }))
    expect(result).toEqual({ ok: false, reason: "user-mismatch" })
  })

  test("replay against a different request nonce is rejected", async () => {
    const result = await ConfigSignature.verify(base({ expectedNonce: ConfigSignature.newNonce() }))
    expect(result).toEqual({ ok: false, reason: "nonce-mismatch" })
  })

  test("a tampered body is rejected", async () => {
    const result = await ConfigSignature.verify(base({ rawBody: vectors.configBody.replace("[]", '["x"]') }))
    expect(result).toEqual({ ok: false, reason: "body-mismatch" })
  })

  test("a bootstrap signature cannot be replayed as a config response", async () => {
    const result = await ConfigSignature.verify(base({ header: vectors.headers.bootstrap }))
    expect(result).toEqual({ ok: false, reason: "wrong-type" })
  })

  test("a foreign-tenant negative control is rejected", async () => {
    const foreign: ConfigSignature.TrustAnchor = {
      v: 1,
      tenantId: "99999999-9999-4999-8999-999999999999",
      keys: [k1],
    }
    expect(await ConfigSignature.verify(base({ anchor: foreign }))).toEqual({ ok: false, reason: "tenant-mismatch" })
  })

  test("missing or malformed headers are rejected", async () => {
    expect(await ConfigSignature.verify(base({ header: null }))).toEqual({ ok: false, reason: "malformed-header" })
    expect(await ConfigSignature.verify(base({ header: "deadbeef" }))).toEqual({
      ok: false,
      reason: "malformed-header",
    })
  })
})

describe("ConfigSignature rotation", () => {
  test("the announced next key is added to the anchor", async () => {
    const result = await ConfigSignature.verify({
      header: vectors.headers.bootstrapWithNext,
      rawBody: vectors.bootstrapBody,
      typ: "bootstrap",
      anchor: anchorK1,
      nowSeconds: now,
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.anchor.keys).toEqual([k1, k2])
  })

  test("a client pinned to the old key follows the endorsement chain", async () => {
    const result = await ConfigSignature.verify(base({ header: vectors.headers.rotated }))
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.envelope.kid).toBe(k2.kid)
      expect(result.anchor.keys).toEqual([k2])
    }
  })

  test("a client that already learned the next key accepts the rotated signer directly", async () => {
    const anchor: ConfigSignature.TrustAnchor = { v: 1, tenantId: vectors.tenantId, keys: [k1, k2] }
    expect((await ConfigSignature.verify(base({ header: vectors.headers.rotated, anchor }))).ok).toBe(true)
  })

  test("an endorsement chain rooted in an unpinned key is rejected", async () => {
    const anchor: ConfigSignature.TrustAnchor = { v: 1, tenantId: vectors.tenantId, keys: [k3] }
    expect(await ConfigSignature.verify(base({ header: vectors.headers.rotated, anchor }))).toEqual({
      ok: false,
      reason: "unknown-key",
    })
  })

  test("a freshly generated rotation round-trips end to end", async () => {
    const current = await ConfigSignature.generateKeyPair()
    const next = await ConfigSignature.generateKeyPair()
    const currentKey = await ConfigSignature.importPrivateKey(current.privateKeyPkcs8)
    const nextKey = await ConfigSignature.importPrivateKey(next.privateKeyPkcs8)
    const link = await ConfigSignature.endorse({
      endorserKey: currentKey,
      endorserKid: current.kid,
      tenantId: vectors.tenantId,
      subject: { kid: next.kid, publicKey: next.publicKey },
    })
    const rawBody = JSON.stringify({ version: "v1" })
    const header = await ConfigSignature.sign({
      privateKey: nextKey,
      kid: next.kid,
      typ: "config",
      tenantId: vectors.tenantId,
      userId: vectors.userId,
      version: "v1",
      rawBody,
      chain: [link],
    })
    const anchor: ConfigSignature.TrustAnchor = {
      v: 1,
      tenantId: vectors.tenantId,
      keys: [{ kid: current.kid, publicKey: current.publicKey }],
    }
    const result = await ConfigSignature.verify({ header, rawBody, typ: "config", anchor })
    expect(result.ok).toBe(true)
  })
})

describe("ConfigSignature helpers", () => {
  test("pinned keys parse from both the colon and JSON forms", () => {
    expect(ConfigSignature.parsePinnedKey(`${k1.kid}:${k1.publicKey}`)).toEqual(k1)
    expect(ConfigSignature.parsePinnedKey(JSON.stringify(k1))).toEqual(k1)
    expect(ConfigSignature.parsePinnedKey("not-a-key")).toBeNull()
  })

  test("kid derivation matches the frozen vectors", async () => {
    expect(await ConfigSignature.deriveKid(k1.publicKey)).toBe(k1.kid)
    expect(await ConfigSignature.deriveKid(k2.publicKey)).toBe(k2.kid)
  })

  test("only well-formed nonces are echoed", () => {
    expect(ConfigSignature.acceptableNonce("short")).toBeUndefined()
    expect(ConfigSignature.acceptableNonce("a".repeat(16))).toBe("a".repeat(16))
    expect(ConfigSignature.acceptableNonce("bad nonce with spaces!!")).toBeUndefined()
  })
})

describe("ConfigSignature gateway trust type", () => {
  async function signedTrust() {
    const pair = await ConfigSignature.generateKeyPair()
    const privateKey = await ConfigSignature.importPrivateKey(pair.privateKeyPkcs8)
    const rawBody = JSON.stringify({ revision: "r1", issuers: [] })
    const header = await ConfigSignature.sign({
      privateKey,
      kid: pair.kid,
      typ: "gateway_trust",
      tenantId: "deployment",
      userId: "gateway",
      version: "r1",
      rawBody,
      nowSeconds: now,
    })
    const anchor: ConfigSignature.TrustAnchor = { v: 1, keys: [{ kid: pair.kid, publicKey: pair.publicKey }] }
    return { header, rawBody, anchor }
  }

  test("a gateway trust document verifies as gateway_trust", async () => {
    const { header, rawBody, anchor } = await signedTrust()
    const result = await ConfigSignature.verify({ header, rawBody, typ: "gateway_trust", anchor, nowSeconds: now })
    expect(result.ok).toBe(true)
  })

  test("a gateway trust document can never be accepted as agent config", async () => {
    const { header, rawBody, anchor } = await signedTrust()
    const result = await ConfigSignature.verify({ header, rawBody, typ: "config", anchor, nowSeconds: now })
    expect(result).toMatchObject({ ok: false, reason: "wrong-type" })
  })

  test("agent config can never be accepted as a gateway trust document", async () => {
    const result = await ConfigSignature.verify(base({ typ: "gateway_trust" }))
    expect(result).toMatchObject({ ok: false, reason: "wrong-type" })
  })
})

describe("ConfigSignature gateway trust vectors shared with the Rust gateway", () => {
  test("the fixture the gateway verifies is a valid TypeScript signature", async () => {
    const shared = (await import("../../../gateway/src/trusted_issuers/fixtures/gateway-trust-vectors.json")).default
    const [kid, publicKey] = shared.pin.split(":") as [string, string]
    const anchor: ConfigSignature.TrustAnchor = { v: 1, keys: [{ kid, publicKey }] }
    const nowSeconds = shared.iat + 10
    const direct = await ConfigSignature.verify({
      header: shared.headers.signedByK1,
      rawBody: shared.rawBody,
      typ: "gateway_trust",
      anchor,
      nowSeconds,
    })
    const rotated = await ConfigSignature.verify({
      header: shared.headers.signedByRotatedK2,
      rawBody: shared.rawBody,
      typ: "gateway_trust",
      anchor,
      nowSeconds,
    })
    const crossType = await ConfigSignature.verify({
      header: shared.headers.signedAsConfig,
      rawBody: shared.rawBody,
      typ: "gateway_trust",
      anchor,
      nowSeconds,
    })
    expect(direct.ok).toBe(true)
    expect(rotated.ok).toBe(true)
    expect(crossType).toMatchObject({ ok: false, reason: "wrong-type" })
  })
})

describe("ConfigSignature header names", () => {
  test("are lower-case house header names", () => {
    expect(ConfigSignature.SIGNATURE_HEADER).toBe("x-ellmgate-config-signature")
    expect(ConfigSignature.NONCE_HEADER).toBe("x-ellmgate-config-nonce")
  })
})
