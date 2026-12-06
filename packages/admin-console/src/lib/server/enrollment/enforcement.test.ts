import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import type { DeviceActivation, DeviceProofDeps } from "./device-proof"

const warnings: Array<Record<string, unknown>> = []
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (_message: string, context: Record<string, unknown>) => warnings.push(context),
    error: () => {},
    info: () => {},
    debug: () => {},
  },
}))

const { enforceDeviceEnrollment } = await import("./enforcement")

const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const NOW = new Date()

const device = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const deviceKeyPub = ConfigSignature.base64UrlEncode(
  new Uint8Array(await crypto.subtle.exportKey("raw", device.publicKey)),
)
const thumbprint = await EnrollmentProtocol.deviceKeyThumbprint(deviceKeyPub)
const signing = await ConfigSignature.generateKeyPair()
const signingKey = await ConfigSignature.importPrivateKey(signing.privateKeyPkcs8)

let activation: DeviceActivation
let storeDown = false

const deps: DeviceProofDeps = {
  now: () => NOW,
  findActivation: async (id) => (id === activation.id ? activation : null),
  reserveNonce: async () => {
    if (storeDown) throw new Error("down")
    return true
  },
}

const sign = (input: { tenantId: string; principal: string; audience: string; nonce?: string; rawBody: string }) =>
  ConfigSignature.sign({
    privateKey: signingKey,
    kid: signing.kid,
    typ: "revocation",
    tenantId: input.tenantId,
    userId: input.principal,
    version: EnrollmentProtocol.REVOCATION_VERSION_LABEL,
    rawBody: input.rawBody,
    nonce: input.nonce,
    audience: input.audience,
    ttlSeconds: EnrollmentProtocol.RESPONSE_TTL_SECONDS,
  })

async function signedHeaders(purpose: EnrollmentProtocol.DeviceProofPurpose = "config") {
  const proof = await EnrollmentProtocol.signDeviceProof(device.privateKey, purpose, {
    enrollmentId: ENROLLMENT,
    ts: Math.floor(NOW.getTime() / 1000),
    nonce: EnrollmentProtocol.newNonce(),
  })
  return { headers: new Headers(EnrollmentProtocol.deviceProofHeaders(proof)), proof }
}

beforeEach(() => {
  activation = {
    id: ENROLLMENT,
    tenantId: TENANT,
    status: "active",
    deviceKeyPub,
    deviceKeyThumbprint: thumbprint,
    revokedAt: null,
    makThumbprint: null,
    scope: null,
  }
  storeDown = false
  warnings.length = 0
})

afterAll(() => mock.restore())

describe("enforceDeviceEnrollment", () => {
  test("lets a request without a device proof continue unchanged", async () => {
    const result = await enforceDeviceEnrollment({
      headers: new Headers(),
      purpose: "config",
      tenantId: TENANT,
      deps,
      sign,
    })
    expect(result).toEqual({ kind: "continue", activation: null, userKey: null })
  })

  test("lets an active, verified device continue with its activation", async () => {
    const { headers } = await signedHeaders()
    const result = await enforceDeviceEnrollment({ headers, purpose: "config", tenantId: TENANT, deps, sign })
    expect(result.kind).toBe("continue")
    if (result.kind === "continue") expect(result.activation?.id).toBe(ENROLLMENT)
  })

  test("answers a revoked device with a signed revocation bound to its key and nonce", async () => {
    activation = { ...activation, status: "revoked", revokedAt: new Date("2027-01-15T07:00:00.000Z") }
    const { headers, proof } = await signedHeaders("bootstrap")
    const result = await enforceDeviceEnrollment({ headers, purpose: "bootstrap", tenantId: TENANT, deps, sign })
    expect(result.kind).toBe("respond")
    if (result.kind !== "respond") return
    expect(result.response.status).toBe(403)
    expect(result.response.headers.get("cache-control")).toBe("no-store")
    expect(result.response.headers.get("x-ellmgate-error-code")).toBe("enrollment_revoked")
    const refusal = (await result.response.json()) as {
      error: { code: string; status: number; details: { notice: string } }
    }
    expect(refusal.error).toMatchObject({ code: "enrollment_revoked", status: 403 })
    const rawBody = refusal.error.details.notice
    expect(EnrollmentProtocol.RevocationNotice.parse(JSON.parse(rawBody))).toEqual({
      v: 1,
      code: "enrollment_revoked",
      enrollment: { state: "revoked", enrollmentId: ENROLLMENT },
      revokedAt: "2027-01-15T07:00:00.000Z",
    })
    const verified = await ConfigSignature.verify({
      header: result.response.headers.get(ConfigSignature.SIGNATURE_HEADER),
      rawBody,
      typ: "revocation",
      anchor: { v: 1, tenantId: TENANT, keys: [{ kid: signing.kid, publicKey: signing.publicKey }] },
      expectedNonce: proof.nonce,
      expectedAudience: thumbprint,
    })
    expect(verified.ok).toBe(true)
  })

  test("refuses an invalid proof with a generic 401 and logs the reason server-side only", async () => {
    const { headers } = await signedHeaders("heartbeat")
    const result = await enforceDeviceEnrollment({ headers, purpose: "config", tenantId: TENANT, deps, sign })
    expect(result.kind).toBe("respond")
    if (result.kind !== "respond") return
    expect(result.response.status).toBe(401)
    const body = await result.response.json()
    expect(body).toMatchObject({
      error: { code: "device_proof_failed", message: "The device enrolment proof was not accepted." },
    })
    expect(warnings).toEqual([{ purpose: "config", reason: "bad_signature" }])
  })

  test("refuses a device that has unenrolled", async () => {
    activation = { ...activation, status: "unenrolled" }
    const { headers } = await signedHeaders()
    const result = await enforceDeviceEnrollment({ headers, purpose: "config", tenantId: TENANT, deps, sign })
    expect(result.kind === "respond" && result.response.status).toBe(401)
  })

  test("answers 503 when replay protection is unavailable", async () => {
    storeDown = true
    const { headers } = await signedHeaders()
    const result = await enforceDeviceEnrollment({ headers, purpose: "config", tenantId: TENANT, deps, sign })
    expect(result.kind === "respond" && result.response.status).toBe(503)
  })
})
