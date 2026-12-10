import { describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

const NOW = 1_800_000_000
const DEPLOYMENT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const AUDIENCE = "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k"
const NONCE = "AAECAwQFBgcICQoLDA0ODw"

async function signer() {
  const pair = await ConfigSignature.generateKeyPair()
  const privateKey = await ConfigSignature.importPrivateKey(pair.privateKeyPkcs8)
  return { pair, privateKey, key: { kid: pair.kid, publicKey: pair.publicKey } }
}

async function signed(typ: ConfigSignature.Typ, overrides: Partial<ConfigSignature.SignInput> = {}) {
  const { privateKey, pair, key } = await signer()
  const rawBody = JSON.stringify({ v: 1, enrollmentId: ENROLLMENT })
  const header = await ConfigSignature.sign({
    privateKey,
    kid: pair.kid,
    typ,
    tenantId: DEPLOYMENT,
    userId: ENROLLMENT,
    version: "enrollment-v1",
    rawBody,
    nonce: NONCE,
    audience: AUDIENCE,
    ttlSeconds: ConfigSignature.BOUND_TTL_SECONDS,
    nowSeconds: NOW,
    ...overrides,
  })
  return { header, rawBody, key }
}

function envelopeOf(header: string): Record<string, unknown> {
  const [encoded] = header.split(".") as [string]
  const bytes = ConfigSignature.base64UrlDecode(encoded)
  return JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array())) as Record<string, unknown>
}

describe("ConfigSignature enrollment type", () => {
  test("every type label is snake_case and the kebab-case spellings are refused", () => {
    for (const typ of ConfigSignature.Typ.options) expect(typ).toMatch(/^[a-z]+(_[a-z]+)*$/)
    for (const kebab of [
      "gateway-trust",
      "user-key",
      "device-cert",
      "bot-policy",
      "bot-revocations",
      "sign-in-settings",
    ]) {
      expect(ConfigSignature.Typ.safeParse(kebab).success).toBe(false)
    }
  })

  test("the type list includes enrollment, revocation, user_key, device_cert and the bot documents", () => {
    expect(ConfigSignature.Typ.options).toEqual([
      "bootstrap",
      "config",
      "gateway_trust",
      "enrollment",
      "revocation",
      "user_key",
      "device_cert",
      "bot_policy",
      "bot_revocations",
      "sign_in_settings",
      "agent_policy",
    ])
  })

  test("user_key responses are bound and device certificates are not", () => {
    expect(ConfigSignature.isBoundType("user_key")).toBe(true)
    expect(ConfigSignature.isBoundType("bot_policy")).toBe(true)
    expect(ConfigSignature.isBoundType("bot_revocations")).toBe(true)
    expect(ConfigSignature.isBoundType("agent_policy")).toBe(true)
    expect(ConfigSignature.isBoundType("device_cert")).toBe(false)
    expect(ConfigSignature.isBoundType("sign_in_settings")).toBe(false)
  })

  test("an enrollment response carries its audience and a lifetime of at most 300 seconds", async () => {
    const { header } = await signed("enrollment")
    const envelope = envelopeOf(header)
    expect(envelope.aud).toBe(AUDIENCE)
    expect(envelope.typ).toBe("enrollment")
    expect(Number(envelope.exp) - Number(envelope.iat)).toBe(300)
    expect(envelope.nonce).toBe(NONCE)
  })

  test("an enrollment response verifies on first use against the key it names", async () => {
    const { header, rawBody, key } = await signed("enrollment")
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: key,
      expectedNonce: NONCE,
      expectedAudience: AUDIENCE,
      nowSeconds: NOW + 5,
    })
    expect(result.ok).toBe(true)
  })

  test("an enrollment response for another device key is refused", async () => {
    const { header, rawBody, key } = await signed("enrollment")
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: key,
      expectedAudience: "B".repeat(43),
      nowSeconds: NOW,
    })
    expect(result).toEqual({ ok: false, reason: "audience-mismatch" })
  })

  test("a bound type is refused when the verifier does not name an audience", async () => {
    const { header, rawBody, key } = await signed("enrollment")
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: key,
      nowSeconds: NOW,
    })
    expect(result).toEqual({ ok: false, reason: "audience-mismatch" })
  })

  test("an enrollment response can never be accepted as bootstrap or config", async () => {
    const { header, rawBody, key } = await signed("enrollment")
    for (const typ of ["bootstrap", "config"] as const) {
      const result = await ConfigSignature.verify({
        header,
        rawBody,
        typ,
        anchor: { v: 1, keys: [key] },
        firstUseKey: key,
        nowSeconds: NOW,
      })
      expect(result).toEqual({ ok: false, reason: "wrong-type" })
    }
  })

  test("signing a bound type with a lifetime over 300 seconds is refused", async () => {
    await expect(signed("enrollment", { ttlSeconds: 301 })).rejects.toThrow()
    await expect(signed("revocation", { ttlSeconds: 3600 })).rejects.toThrow()
  })

  test("signing a bound type without an audience is refused", async () => {
    await expect(signed("enrollment", { audience: undefined })).rejects.toThrow()
  })

  test("an envelope of a bound type with a longer lifetime is malformed", async () => {
    const { privateKey, pair, key } = await signer()
    const rawBody = "{}"
    const envelope = {
      v: 2,
      alg: "Ed25519",
      typ: "enrollment",
      kid: pair.kid,
      tenantId: DEPLOYMENT,
      userId: ENROLLMENT,
      version: "enrollment-v1",
      iat: NOW,
      exp: NOW + 600,
      aud: AUDIENCE,
      bodySha256: await ConfigSignature.sha256Hex(rawBody),
    }
    const encoded = ConfigSignature.base64UrlEncode(new TextEncoder().encode(JSON.stringify(envelope)))
    const signature = new Uint8Array(
      await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(encoded)),
    )
    const result = await ConfigSignature.verify({
      header: `${encoded}.${ConfigSignature.base64UrlEncode(signature)}`,
      rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: key,
      expectedAudience: AUDIENCE,
      nowSeconds: NOW,
    })
    expect(result).toEqual({ ok: false, reason: "malformed-envelope" })
  })

  test("an audience on an unbound type is carried but not required", async () => {
    const { header, rawBody, key } = await signed("config", { ttlSeconds: 600 })
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "config",
      anchor: { v: 1, keys: [key] },
      nowSeconds: NOW,
    })
    expect(result.ok).toBe(true)
  })

  test("an expired enrollment response is refused", async () => {
    const { header, rawBody, key } = await signed("enrollment")
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: key,
      expectedAudience: AUDIENCE,
      nowSeconds: NOW + 300 + ConfigSignature.CLOCK_SKEW_SECONDS + 1,
    })
    expect(result).toEqual({ ok: false, reason: "expired" })
  })
})

describe("ConfigSignature revocation type", () => {
  test("a revocation notice verifies only against a pinned anchor", async () => {
    const { header, rawBody, key } = await signed("revocation")
    const pinned = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "revocation",
      anchor: { v: 1, tenantId: DEPLOYMENT, keys: [key] },
      expectedAudience: AUDIENCE,
      nowSeconds: NOW,
    })
    const firstUse = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "revocation",
      anchor: null,
      firstUseKey: key,
      expectedAudience: AUDIENCE,
      nowSeconds: NOW,
    })
    expect(pinned.ok).toBe(true)
    expect(firstUse).toEqual({ ok: false, reason: "no-trust-anchor" })
  })

  test("a revocation notice for another deployment is refused", async () => {
    const { header, rawBody, key } = await signed("revocation")
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "revocation",
      anchor: { v: 1, tenantId: "22222222-2222-4222-8222-222222222222", keys: [key] },
      expectedAudience: AUDIENCE,
      nowSeconds: NOW,
    })
    expect(result).toEqual({ ok: false, reason: "tenant-mismatch" })
  })
})

describe("ConfigSignature user_key and device_cert types", () => {
  test("a user-key response is never trusted on first use", async () => {
    const { header, rawBody, key } = await signed("user_key")
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "user_key",
      anchor: null,
      firstUseKey: key,
      expectedAudience: AUDIENCE,
      nowSeconds: NOW,
    })
    expect(result).toEqual({ ok: false, reason: "no-trust-anchor" })
  })

  test("signing a user-key response over 300 seconds or without an audience is refused", async () => {
    await expect(signed("user_key", { ttlSeconds: 301 })).rejects.toThrow()
    await expect(signed("user_key", { audience: undefined })).rejects.toThrow()
  })

  test("a device certificate lives up to an hour with the gateway audience", async () => {
    const { header, rawBody, key } = await signed("device_cert", {
      nonce: null,
      audience: "gateway",
      ttlSeconds: ConfigSignature.MAX_LIFETIME_SECONDS,
    })
    const result = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "device_cert",
      anchor: { v: 1, tenantId: DEPLOYMENT, keys: [key] },
      expectedAudience: "gateway",
      nowSeconds: NOW + 3000,
    })
    expect(result.ok).toBe(true)
  })
})
