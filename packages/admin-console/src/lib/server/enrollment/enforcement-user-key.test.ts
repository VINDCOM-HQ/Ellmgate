import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { UserKeyVerify } from "@vindcom/platform-core/enrollment/user-key-verify"
import type { DeviceProofDeps } from "./device-proof"
import type { UserKeyProofDeps, UserKeyRecord } from "./user-key-proof"

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}))

const { enforceDeviceEnrollment } = await import("./enforcement")
const { userKeySigner } = await import("./user-key-signing")

const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const KEY_ID = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const USER = "a1111111-1111-4111-8111-111111111111"
const NOW = new Date()
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)

const signing = await ConfigSignature.generateKeyPair()
const signingKey = await ConfigSignature.importPrivateKey(signing.privateKeyPkcs8)
const signer = userKeySigner(TENANT, { kid: signing.kid, privateKey: signingKey, chain: [] })
const anchor: ConfigSignature.TrustAnchor = {
  v: 1,
  tenantId: TENANT,
  keys: [{ kid: signing.kid, publicKey: signing.publicKey }],
}

const userKey = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const userKeyPub = ConfigSignature.base64UrlEncode(
  new Uint8Array(await crypto.subtle.exportKey("raw", userKey.publicKey)),
)
const thumbprint = await UserKeyProtocol.userKeyThumbprint(userKeyPub)
const ath = await UserKeyProtocol.ath("bearer-token")

let key: UserKeyRecord

const deviceDeps: DeviceProofDeps = {
  now: () => NOW,
  findActivation: async () => null,
  reserveNonce: async () => true,
}

function userKeyDeps(): UserKeyProofDeps {
  return {
    now: () => NOW,
    findUserKey: async (id) => (id === key.id ? key : null),
    reserveNonce: async () => true,
    callerUserId: async () => USER,
    revokeForSubjectMismatch: async () => {},
    isBlocked: async () => false,
    recordAttestation: async () => {},
    touch: async () => {},
  }
}

async function headers(purpose: EnrollmentProtocol.DeviceProofPurpose = "config") {
  const proof = await UserKeyHeaders.signUserKeyProof(
    userKey.privateKey,
    purpose,
    { enrollmentId: ENROLLMENT, userKeyId: KEY_ID, ts: NOW_SECONDS, nonce: EnrollmentProtocol.newNonce() },
    ath,
  )
  return { headers: new Headers(UserKeyHeaders.userKeyProofHeaders(proof, null)), proof }
}

const enforce = (requestHeaders: Headers, bearerHash: string | null = ath) =>
  enforceDeviceEnrollment({
    headers: requestHeaders,
    purpose: "config",
    tenantId: TENANT,
    deps: deviceDeps,
    sign: async () => "unused.signature",
    userKey: { deps: userKeyDeps(), bearerHash, signV2: signer.signRevocationV2 },
  })

beforeEach(() => {
  key = {
    id: KEY_ID,
    tenantId: TENANT,
    activationId: ENROLLMENT,
    userId: USER,
    keyPub: userKeyPub,
    keyThumbprint: thumbprint,
    binding: "asserted",
    status: "active",
    statusReason: null,
    attestedAt: null,
    lastSeenAt: null,
    closedAt: null,
    activation: { status: "active", revokedAt: null, makPub: null, makThumbprint: null, deviceKeyThumbprint: null },
  }
})

afterAll(() => mock.restore())

describe("enforceDeviceEnrollment with user-key proofs", () => {
  test("continues with the verified user key", async () => {
    const result = await enforce((await headers()).headers)
    expect(result).toMatchObject({ kind: "continue", activation: null, userKey: { key: { id: KEY_ID } } })
  })

  test("a user-key proof without a bearer to bind it to is refused", async () => {
    const result = await enforce((await headers()).headers, null)
    expect(result.kind).toBe("respond")
    if (result.kind === "respond") expect(result.response.status).toBe(401)
  })

  test("a partial user-key header set and an attestation on a config request are malformed", async () => {
    const partial = (await headers()).headers
    partial.delete(EnrollmentProtocol.HEADERS.signature)
    for (const value of [partial, new Headers({ [UserKeyHeaders.HEADERS.machineAttestation]: "A".repeat(86) })]) {
      const result = await enforce(value)
      expect(result.kind === "respond" && result.response.status).toBe(401)
    }
  })

  test("a revoked key answers a signed version 2 notice the engine verifies", async () => {
    key = { ...key, status: "revoked", statusReason: "admin", closedAt: NOW }
    const built = await headers()
    const result = await enforce(built.headers)
    expect(result.kind).toBe("respond")
    if (result.kind !== "respond") return
    expect(result.response.status).toBe(403)
    expect(result.response.headers.get("cache-control")).toBe("no-store")
    expect(result.response.headers.get("x-ellmgate-error-code")).toBe("enrollment_revoked")
    const refusal = (await result.response.json()) as { error: { details: { notice: string } } }
    const notice = await UserKeyVerify.verifyRevocationNoticeV2({
      header: result.response.headers.get(ConfigSignature.SIGNATURE_HEADER),
      rawBody: refusal.error.details.notice,
      anchor,
      proofNonce: built.proof.nonce,
      userKeyThumbprint: thumbprint,
      userKeyId: KEY_ID,
      enrollmentId: ENROLLMENT,
      nowSeconds: NOW_SECONDS,
    })
    expect(notice).toMatchObject({ scope: "user_key", reregister: true })
  })

  test("a superseded key gets device_proof_failed so the engine registers again", async () => {
    key = { ...key, status: "superseded", closedAt: NOW }
    const result = await enforce((await headers()).headers)
    expect(result.kind === "respond" && result.response.status).toBe(401)
    if (result.kind === "respond") {
      expect(await result.response.json()).toMatchObject({
        error: { code: "device_proof_failed", details: { reason: "revoked" } },
      })
    }
  })

  test("an unknown key answers the unknown_key reason", async () => {
    key = { ...key, id: "8a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f" }
    const result = await enforce((await headers()).headers)
    if (result.kind !== "respond") throw new Error("expected a response")
    expect(await result.response.json()).toMatchObject({
      error: { code: "device_proof_failed", details: { reason: "unknown_key" } },
    })
  })

  test("a forged signature answers the bad_signature reason", async () => {
    const built = await headers()
    built.headers.set(EnrollmentProtocol.HEADERS.signature, "A".repeat(86))
    const result = await enforce(built.headers)
    if (result.kind !== "respond") throw new Error("expected a response")
    expect(await result.response.json()).toMatchObject({
      error: { code: "device_proof_failed", details: { reason: "bad_signature" } },
    })
  })

  test("transient refusals answer the retry reason so the engine keeps its key", async () => {
    const replayed = await enforceDeviceEnrollment({
      headers: (await headers()).headers,
      purpose: "config",
      tenantId: TENANT,
      deps: deviceDeps,
      sign: async () => "unused.signature",
      userKey: {
        deps: { ...userKeyDeps(), reserveNonce: async () => false },
        bearerHash: ath,
        signV2: signer.signRevocationV2,
      },
    })
    const unbound = await enforce((await headers()).headers, null)
    for (const result of [replayed, unbound]) {
      if (result.kind !== "respond") throw new Error("expected a response")
      expect(await result.response.json()).toMatchObject({
        error: { code: "device_proof_failed", details: { reason: "retry" } },
      })
    }
  })
})
