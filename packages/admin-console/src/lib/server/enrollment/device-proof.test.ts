import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { checkDeviceProof, type DeviceActivation, type DeviceProofDeps } from "./device-proof"

const TENANT = "11111111-1111-4111-8111-111111111111"
const FOREIGN_TENANT = "22222222-2222-4222-8222-222222222222"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const NOW = new Date("2027-01-15T08:00:00.000Z")
const NOW_S = Math.floor(NOW.getTime() / 1000)

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const deviceKeyPub = ConfigSignature.base64UrlEncode(
  new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
)
const thumbprint = await EnrollmentProtocol.deviceKeyThumbprint(deviceKeyPub)

let activation: DeviceActivation | null
let nonces: Set<string>
let storeDown: boolean

function deps(): DeviceProofDeps {
  return {
    now: () => NOW,
    findActivation: async (id) => (activation && activation.id === id ? activation : null),
    reserveNonce: async (enrollmentId, nonce) => {
      if (storeDown) throw new Error("down")
      const key = `${enrollmentId}:${nonce}`
      if (nonces.has(key)) return false
      nonces.add(key)
      return true
    },
  }
}

async function headers(
  purpose: EnrollmentProtocol.DeviceProofPurpose = "heartbeat",
  overrides: Partial<EnrollmentProtocol.UnsignedDeviceProof> = {},
) {
  const proof = await EnrollmentProtocol.signDeviceProof(pair.privateKey, purpose, {
    enrollmentId: ENROLLMENT,
    ts: NOW_S,
    nonce: EnrollmentProtocol.newNonce(),
    ...overrides,
  })
  return new Headers(EnrollmentProtocol.deviceProofHeaders(proof))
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
  nonces = new Set()
  storeDown = false
})

describe("checkDeviceProof", () => {
  test("reports absent when no proof headers are sent", async () => {
    expect(await checkDeviceProof(deps(), new Headers(), "heartbeat", TENANT)).toEqual({ kind: "absent" })
  })

  test("verifies a fresh proof signed by the bound device key", async () => {
    const outcome = await checkDeviceProof(deps(), await headers(), "heartbeat", TENANT)
    expect(outcome.kind).toBe("verified")
    if (outcome.kind === "verified") expect(outcome.activation.deviceKeyThumbprint).toBe(thumbprint)
  })

  test("rejects a replayed proof", async () => {
    const sent = await headers()
    expect((await checkDeviceProof(deps(), sent, "heartbeat", TENANT)).kind).toBe("verified")
    expect(await checkDeviceProof(deps(), sent, "heartbeat", TENANT)).toEqual({
      kind: "invalid",
      reason: "replayed_nonce",
    })
  })

  test("rejects a proof signed for another purpose", async () => {
    const outcome = await checkDeviceProof(deps(), await headers("heartbeat"), "unenroll", TENANT)
    expect(outcome).toEqual({ kind: "invalid", reason: "bad_signature" })
  })

  test("rejects a proof outside the replay window in either direction", async () => {
    const window = EnrollmentProtocol.DEVICE_PROOF_WINDOW_SECONDS
    const old = await checkDeviceProof(deps(), await headers("heartbeat", { ts: NOW_S - window - 1 }), "heartbeat")
    const future = await checkDeviceProof(deps(), await headers("heartbeat", { ts: NOW_S + window + 1 }), "heartbeat")
    expect(old).toEqual({ kind: "invalid", reason: "stale" })
    expect(future).toEqual({ kind: "invalid", reason: "stale" })
  })

  test("rejects a proof signed by another key", async () => {
    const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign"])) as CryptoKeyPair
    const proof = await EnrollmentProtocol.signDeviceProof(other.privateKey, "heartbeat", {
      enrollmentId: ENROLLMENT,
      ts: NOW_S,
      nonce: EnrollmentProtocol.newNonce(),
    })
    const outcome = await checkDeviceProof(
      deps(),
      new Headers(EnrollmentProtocol.deviceProofHeaders(proof)),
      "heartbeat",
      TENANT,
    )
    expect(outcome).toEqual({ kind: "invalid", reason: "bad_signature" })
    expect(nonces.size).toBe(0)
  })

  test("treats an activation of a foreign tenant as unknown", async () => {
    const outcome = await checkDeviceProof(deps(), await headers(), "heartbeat", FOREIGN_TENANT)
    expect(outcome).toEqual({ kind: "invalid", reason: "foreign_tenant" })
  })

  test("rejects an unknown enrolment", async () => {
    const unknown = await checkDeviceProof(
      deps(),
      await headers("heartbeat", { enrollmentId: "00000000-0000-4000-8000-000000000000" }),
      "heartbeat",
      TENANT,
    )
    expect(unknown).toEqual({ kind: "invalid", reason: "unknown_activation" })
  })

  test("rejects partial or malformed headers", async () => {
    const partial = await headers()
    partial.delete(EnrollmentProtocol.HEADERS.nonce)
    expect(await checkDeviceProof(deps(), partial, "heartbeat", TENANT)).toEqual({
      kind: "invalid",
      reason: "malformed",
    })
    const bad = await headers()
    bad.set(EnrollmentProtocol.HEADERS.enrollmentId, "../../etc/passwd")
    expect(await checkDeviceProof(deps(), bad, "heartbeat", TENANT)).toEqual({ kind: "invalid", reason: "malformed" })
  })

  test("reports the store as unavailable instead of accepting the proof", async () => {
    storeDown = true
    expect(await checkDeviceProof(deps(), await headers(), "heartbeat", TENANT)).toEqual({ kind: "unavailable" })
  })

  test("returns revoked activations as verified so the caller can send a signed revocation", async () => {
    activation = { ...activation!, status: "revoked", revokedAt: new Date(NOW.getTime() - 1000) }
    const outcome = await checkDeviceProof(deps(), await headers(), "heartbeat", TENANT)
    expect(outcome.kind).toBe("verified")
    if (outcome.kind === "verified") expect(outcome.activation.status).toBe("revoked")
  })

  test("a bot replica's device key proves only its own unenrolment", async () => {
    const ordinary = activation!
    const verifiable = []
    for (const purpose of EnrollmentProtocol.DeviceProofPurpose.options) {
      activation = ordinary
      const outcome = await checkDeviceProof(deps(), await headers(purpose), purpose, TENANT)
      if (outcome.kind === "verified") verifiable.push(purpose)
    }
    expect(verifiable).toContain("heartbeat")
    expect(verifiable).toContain("unenroll")
    for (const purpose of verifiable) {
      activation = { ...ordinary, scope: "bot_replica" }
      const outcome = await checkDeviceProof(deps(), await headers(purpose), purpose, TENANT)
      expect([purpose, outcome.kind === "verified" ? "verified" : outcome]).toEqual([
        purpose,
        purpose === "unenroll" ? "verified" : { kind: "invalid", reason: "unknown_activation" },
      ])
    }
  })
})
