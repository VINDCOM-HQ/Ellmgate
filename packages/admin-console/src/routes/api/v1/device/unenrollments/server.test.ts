import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import type { DeviceActivation } from "#lib/server/enrollment/device-proof.ts"

const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

const device = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const deviceKeyPub = ConfigSignature.base64UrlEncode(
  new Uint8Array(await crypto.subtle.exportKey("raw", device.publicKey)),
)
const thumbprint = await EnrollmentProtocol.deviceKeyThumbprint(deviceKeyPub)

let activation: DeviceActivation | null
let rateAllowed = true
let storeDown = false
const unenrolled: string[] = []
const usedNonces = new Set<string>()

mock.module("#lib/server/enrollment/activation-store.ts", () => ({
  deviceProofDeps: () => ({
    now: () => new Date(),
    findActivation: async (id: string) => (activation?.id === id ? activation : null),
    reserveNonce: async (id: string, nonce: string) => {
      if (storeDown) throw new Error("down")
      const key = `${id}:${nonce}`
      if (usedNonces.has(key)) return false
      usedNonces.add(key)
      return true
    },
  }),
  markUnenrolled: async ({ activation: bound }: { activation: { id: string } }) => {
    unenrolled.push(bound.id)
    return "unenrolled"
  },
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: () => "203.0.113.7",
  allowEnrollmentRequest: async () => rateAllowed,
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const { POST } = await import("./+server")

async function proofHeaders(purpose: EnrollmentProtocol.DeviceProofPurpose = "unenroll", key = device.privateKey) {
  const proof = await EnrollmentProtocol.signDeviceProof(key, purpose, {
    enrollmentId: ENROLLMENT,
    ts: Math.floor(Date.now() / 1000),
    nonce: EnrollmentProtocol.newNonce(),
  })
  return EnrollmentProtocol.deviceProofHeaders(proof)
}

function call(headers: Record<string, string>, body = "") {
  return POST({
    request: new Request("https://console.example.com/api/v1/device/unenrollments", { method: "POST", headers, body }),
  } as never)
}

beforeEach(() => {
  activation = {
    id: ENROLLMENT,
    tenantId: TENANT,
    status: "active",
    deviceKeyPub,
    deviceKeyThumbprint: thumbprint,
    revokedAt: null,
  }
  rateAllowed = true
  storeDown = false
  unenrolled.length = 0
})

afterAll(() => mock.restore())

describe("POST /api/v1/device/unenrollments", () => {
  test("unenrols an activation when the proof is signed by its device key", async () => {
    const response = await call(await proofHeaders())
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { state: "unenrolled", enrollmentId: ENROLLMENT } })
    expect(unenrolled).toEqual([ENROLLMENT])
  })

  test("refuses without a device proof", async () => {
    const response = await call({})
    expect(response.status).toBe(401)
    expect((await response.json()).error.code).toBe("device_proof_failed")
    expect(unenrolled).toEqual([])
  })

  test("refuses a proof made by another key or for another purpose", async () => {
    const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign"])) as CryptoKeyPair
    expect((await call(await proofHeaders("unenroll", other.privateKey))).status).toBe(401)
    expect((await call(await proofHeaders("heartbeat"))).status).toBe(401)
    expect(unenrolled).toEqual([])
  })

  test("refuses a replayed proof", async () => {
    const headers = await proofHeaders()
    expect((await call(headers)).status).toBe(200)
    expect((await call(headers)).status).toBe(401)
  })

  test("keeps a revoked activation revoked", async () => {
    activation = { ...activation!, status: "revoked", revokedAt: new Date() }
    const response = await call(await proofHeaders())
    expect(await response.json()).toEqual({ data: { state: "revoked", enrollmentId: ENROLLMENT } })
    expect(unenrolled).toEqual([])
  })

  test("rejects a request body", async () => {
    expect((await call(await proofHeaders(), JSON.stringify({ enrollmentId: ENROLLMENT }))).status).toBe(400)
  })

  test("answers 429 when rate limited and 503 when replay protection is down", async () => {
    rateAllowed = false
    expect((await call(await proofHeaders())).status).toBe(429)
    rateAllowed = true
    storeDown = true
    expect((await call(await proofHeaders())).status).toBe(503)
  })
})
