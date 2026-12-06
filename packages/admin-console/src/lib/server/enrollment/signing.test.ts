import { afterAll, describe, expect, mock, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const AUDIENCE = "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc"
const NONCE = "YGFiY2RlZmdoaWprbG1ubw"

const pair = await ConfigSignature.generateKeyPair()
const recoveryPair = await ConfigSignature.generateKeyPair()
const privateKey = await ConfigSignature.importPrivateKey(pair.privateKeyPkcs8)
const recovery = { kid: recoveryPair.kid, publicKey: recoveryPair.publicKey }

mock.module("#lib/server/config-signing-keys.ts", () => ({
  loadSigningMaterial: async () => ({
    tenantId: TENANT,
    kid: pair.kid,
    publicKey: pair.publicKey,
    privateKey,
    chain: [],
    recovery,
  }),
}))

const { loadEnrollmentSigner, signRevocation, GATEWAY_REVOCATION_AUDIENCE } = await import("./signing")

function envelope(header: string): Record<string, unknown> {
  const bytes = ConfigSignature.base64UrlDecode(header.split(".")[0] ?? "")
  return JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array())) as Record<string, unknown>
}

afterAll(() => mock.restore())

describe("enrolment signing", () => {
  test("signs an enrolment response bound to the device key, the request nonce and five minutes", async () => {
    const signer = await loadEnrollmentSigner(TENANT)
    expect(signer.key).toEqual({ kid: pair.kid, publicKey: pair.publicKey })
    const header = await signer.sign({
      version: "enrollment-v1",
      enrollmentId: ENROLLMENT,
      rawBody: "{}",
      nonce: NONCE,
      audience: AUDIENCE,
    })
    const claims = envelope(header)
    expect(claims).toMatchObject({
      typ: "enrollment",
      tenantId: TENANT,
      userId: ENROLLMENT,
      version: "enrollment-v1",
      nonce: NONCE,
      aud: AUDIENCE,
      recovery,
    })
    expect(Number(claims.exp) - Number(claims.iat)).toBe(300)
    const verified = await ConfigSignature.verify({
      header,
      rawBody: "{}",
      typ: "enrollment",
      anchor: null,
      firstUseKey: signer.key,
      expectedNonce: NONCE,
      expectedAudience: AUDIENCE,
    })
    expect(verified.ok).toBe(true)
    if (verified.ok) expect(verified.anchor.recovery).toEqual(recovery)
  })

  test("signs revocation notices and the gateway feed as the revocation type", async () => {
    const header = await signRevocation({
      tenantId: TENANT,
      principal: GATEWAY_REVOCATION_AUDIENCE,
      audience: GATEWAY_REVOCATION_AUDIENCE,
      rawBody: "{}",
    })
    expect(envelope(header)).toMatchObject({ typ: "revocation", aud: "gateway", userId: "gateway" })
    const verified = await ConfigSignature.verify({
      header,
      rawBody: "{}",
      typ: "revocation",
      anchor: { v: 1, tenantId: TENANT, keys: [{ kid: pair.kid, publicKey: pair.publicKey }] },
      expectedAudience: "gateway",
    })
    expect(verified.ok).toBe(true)
  })
})
