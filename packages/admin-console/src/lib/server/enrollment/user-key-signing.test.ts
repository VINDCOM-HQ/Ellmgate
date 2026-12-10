import { describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { UserKeyVerify } from "@vindcom/platform-core/enrollment/user-key-verify"
import { certificateWindow, issueDeviceCert } from "./device-cert"
import { userKeySigner } from "./user-key-signing"

const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const USER_KEY = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const SUBJECT = "idp-subject-123"
const NOW = new Date("2027-01-15T08:00:00.000Z")
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)

const pair = await ConfigSignature.generateKeyPair()
const privateKey = await ConfigSignature.importPrivateKey(pair.privateKeyPkcs8)
const anchor: ConfigSignature.TrustAnchor = {
  v: 1,
  tenantId: TENANT,
  keys: [{ kid: pair.kid, publicKey: pair.publicKey }],
}
const signer = userKeySigner(TENANT, { kid: pair.kid, privateKey, chain: [] }, () => NOW_SECONDS)

async function userKey() {
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  const pub = ConfigSignature.base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)))
  return { pub, thumbprint: await UserKeyProtocol.userKeyThumbprint(pub) }
}

describe("userKeySigner", () => {
  test("signs a registration response the P0 verifier accepts against the stored anchor", async () => {
    const key = await userKey()
    const nonce = EnrollmentProtocol.newNonce()
    const rawBody = JSON.stringify({
      v: 1,
      userKeyId: USER_KEY,
      enrollmentId: ENROLLMENT,
      binding: "asserted",
      attestedAt: null,
      supersedes: null,
      deviceCert: { body: "Ym9keQ", signature: "a.b" },
      issuedAt: NOW.toISOString(),
    })
    const header = await signer.signRegistration({ userKeyId: USER_KEY, nonce, audience: key.thumbprint, rawBody })
    const verified = await UserKeyVerify.verifyRegisterResponse({
      header,
      rawBody,
      anchor,
      nonce,
      userKeyThumbprint: key.thumbprint,
      enrollmentId: ENROLLMENT,
      nowSeconds: NOW_SECONDS,
    })
    expect(verified?.userKeyId).toBe(USER_KEY)
  })

  test("signs a version 2 revocation notice bound to the key, the proof nonce and the key id", async () => {
    const key = await userKey()
    const nonce = EnrollmentProtocol.newNonce()
    const notice: UserKeyDocuments.RevocationNoticeV2 = {
      v: 2,
      code: "enrollment_revoked",
      scope: "user_key",
      enrollment: { state: "revoked", enrollmentId: ENROLLMENT },
      userKeyId: USER_KEY,
      reregister: false,
      revokedAt: NOW.toISOString(),
    }
    const rawBody = JSON.stringify(notice)
    const header = await signer.signRevocationV2({ userKeyId: USER_KEY, nonce, audience: key.thumbprint, rawBody })
    const verified = await UserKeyVerify.verifyRevocationNoticeV2({
      header,
      rawBody,
      anchor,
      proofNonce: nonce,
      userKeyThumbprint: key.thumbprint,
      userKeyId: USER_KEY,
      enrollmentId: ENROLLMENT,
      nowSeconds: NOW_SECONDS,
    })
    expect(verified?.scope).toBe("user_key")
  })

  test("signs a machine attestation response with its own version label", async () => {
    const nonce = EnrollmentProtocol.newNonce()
    const thumbprint = "A".repeat(43)
    const rawBody = JSON.stringify({
      v: 1,
      enrollmentId: ENROLLMENT,
      makThumbprint: thumbprint,
      registeredAt: NOW.toISOString(),
    })
    const header = await signer.signMachineAttestation({
      enrollmentId: ENROLLMENT,
      nonce,
      audience: thumbprint,
      rawBody,
    })
    const verified = await UserKeyVerify.verifyMachineAttestationResponse({
      header,
      rawBody,
      anchor,
      proofNonce: nonce,
      deviceKeyThumbprint: thumbprint,
      enrollmentId: ENROLLMENT,
      makThumbprint: thumbprint,
      nowSeconds: NOW_SECONDS,
    })
    expect(verified?.makThumbprint).toBe(thumbprint)
  })
})

describe("device agent policy", () => {
  test("signs the policy bound to the machine enrolment, its device key and the proof nonce", async () => {
    const key = await userKey()
    const nonce = EnrollmentProtocol.newNonce()
    const rawBody = JSON.stringify({ schemaVersion: 1 })
    const header = await signer.signAgentPolicy({ enrollmentId: ENROLLMENT, nonce, audience: key.thumbprint, rawBody })
    const bound = { header, rawBody, typ: "agent_policy" as const, anchor, nowSeconds: NOW_SECONDS }
    const verified = await ConfigSignature.verify({
      ...bound,
      expectedNonce: nonce,
      expectedUserId: ENROLLMENT,
      expectedAudience: key.thumbprint,
    })
    expect(verified.ok).toBe(true)
    expect(verified.ok ? verified.envelope.typ : null).toBe("agent_policy")
    expect(
      (
        await ConfigSignature.verify({
          ...bound,
          expectedNonce: "other",
          expectedUserId: ENROLLMENT,
          expectedAudience: key.thumbprint,
        })
      ).ok,
    ).toBe(false)
    expect(
      (
        await ConfigSignature.verify({
          ...bound,
          expectedNonce: nonce,
          expectedUserId: USER_KEY,
          expectedAudience: key.thumbprint,
        })
      ).ok,
    ).toBe(false)
    expect((await ConfigSignature.verify({ ...bound, expectedNonce: nonce, expectedUserId: ENROLLMENT })).ok).toBe(
      false,
    )
    expect(
      (
        await ConfigSignature.verify({
          ...bound,
          typ: "config",
          expectedNonce: nonce,
          expectedUserId: ENROLLMENT,
          expectedAudience: key.thumbprint,
        })
      ).ok,
    ).toBe(false)
  })
})

describe("device certificates", () => {
  test("a fresh machine-attested key gets a cert that ends when its attestation goes stale", () => {
    const attestedAt = new Date(NOW.getTime() - 23.5 * 3_600_000)
    const window = certificateWindow({ now: NOW, binding: "machine_attested", attestedAt, attestationMaxAgeHours: 24 })
    expect(window.binding).toBe("machine_attested")
    expect(window.notAfterSeconds).toBe(NOW_SECONDS + 1800)
  })

  test("a stale machine-attested key is certified as asserted for the full hour", () => {
    const attestedAt = new Date(NOW.getTime() - 25 * 3_600_000)
    const window = certificateWindow({ now: NOW, binding: "machine_attested", attestedAt, attestationMaxAgeHours: 24 })
    expect(window).toEqual({ binding: "asserted", attestedAt: null, notAfterSeconds: NOW_SECONDS + 3600 })
  })

  test("the issued cert verifies for the IdP subject at the gateway audience and never carries chain material", async () => {
    const key = await userKey()
    const chained = userKeySigner(
      TENANT,
      {
        kid: pair.kid,
        privateKey,
        chain: [{ kid: pair.kid, publicKey: pair.publicKey, endorsedBy: pair.kid, sig: "s".repeat(86) }],
      },
      () => NOW_SECONDS,
    )
    const issued = await issueDeviceCert(chained, {
      subject: SUBJECT,
      now: NOW,
      attestationMaxAgeHours: 24,
      cert: {
        userKeyId: USER_KEY,
        userKeyPub: key.pub,
        userKeyThumbprint: key.thumbprint,
        enrollmentId: ENROLLMENT,
        deviceKeyThumbprint: (await userKey()).thumbprint,
        binding: "machine_attested",
        attestedAt: NOW,
      },
    })
    const verified = await UserKeyVerify.verifyDeviceCert({
      value: issued.header,
      anchor,
      subject: SUBJECT,
      nowSeconds: NOW_SECONDS,
    })
    expect(verified).toMatchObject({ binding: "machine_attested", userKeyId: USER_KEY })
    expect(UserKeyDocuments.deviceCertValue(issued.ref)).toBe(issued.header)
    expect(
      await UserKeyVerify.verifyDeviceCert({ value: issued.header, anchor, subject: "other", nowSeconds: NOW_SECONDS }),
    ).toBeNull()
  })
})
