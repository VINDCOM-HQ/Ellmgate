import { describe, expect, test } from "bun:test"
import type { DeviceActivation } from "./device-proof"
import type { VerifiedUserKey } from "./enforcement"
import { certificateSubject, certifiedKeyFor, enrolledDeviceRefusal, RefusalSampler } from "./enrolled-device"

const NOW = new Date("2027-01-15T08:00:00.000Z")
const HOUR = 3_600_000
const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const MAK = { kty: "EC" as const, crv: "P-256" as const, x: "x", y: "y" }

function userKey(overrides: Partial<VerifiedUserKey["key"]> = {}, attested = false): VerifiedUserKey {
  return {
    attested,
    key: {
      id: "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
      tenantId: TENANT,
      activationId: ENROLLMENT,
      userId: "a1111111-1111-4111-8111-111111111111",
      keyPub: "P".repeat(43),
      keyThumbprint: "T".repeat(43),
      binding: "machine_attested",
      status: "active",
      statusReason: null,
      attestedAt: new Date(NOW.getTime() - HOUR),
      lastSeenAt: null,
      closedAt: null,
      activation: {
        status: "active",
        revokedAt: null,
        makPub: MAK,
        makThumbprint: "M".repeat(43),
        deviceKeyThumbprint: "D".repeat(43),
      },
      ...overrides,
    },
  }
}

function activation(scope: "machine" | "user" | null): DeviceActivation {
  return {
    id: ENROLLMENT,
    tenantId: TENANT,
    status: "active",
    deviceKeyPub: "K".repeat(43),
    deviceKeyThumbprint: "D".repeat(43),
    revokedAt: null,
    makThumbprint: null,
    scope,
  }
}

const policy = (required: boolean) => ({ required, attestationMaxAgeHours: 24, now: NOW })

describe("enrolledDeviceRefusal", () => {
  test("admits everything while the requirement is off", () => {
    expect(enrolledDeviceRefusal({ activation: null, userKey: null }, policy(false))).toBeNull()
    expect(
      enrolledDeviceRefusal({ activation: null, userKey: userKey({ binding: "asserted" }) }, policy(false)),
    ).toBeNull()
  })

  test("admits a fresh machine-attested key and a user enrolment without a separate user key", () => {
    expect(enrolledDeviceRefusal({ activation: null, userKey: userKey() }, policy(true))).toBeNull()
    expect(enrolledDeviceRefusal({ activation: activation("user"), userKey: null }, policy(true))).toBeNull()
  })

  test("refuses proof-less, asserted, stale, MAK-less and machine-device-key requests", () => {
    expect(enrolledDeviceRefusal({ activation: null, userKey: null }, policy(true))).toBe("no_proof")
    expect(
      enrolledDeviceRefusal(
        { activation: null, userKey: userKey({ binding: "asserted", attestedAt: null }) },
        policy(true),
      ),
    ).toBe("asserted")
    expect(
      enrolledDeviceRefusal(
        { activation: null, userKey: userKey({ attestedAt: new Date(NOW.getTime() - 25 * HOUR) }) },
        policy(true),
      ),
    ).toBe("attestation_stale")
    const noMak = userKey()
    expect(
      enrolledDeviceRefusal(
        {
          activation: null,
          userKey: { ...noMak, key: { ...noMak.key, activation: { ...noMak.key.activation, makPub: null } } },
        },
        policy(true),
      ),
    ).toBe("no_mak")
    expect(enrolledDeviceRefusal({ activation: activation("machine"), userKey: null }, policy(true))).toBe(
      "machine_proof",
    )
    expect(enrolledDeviceRefusal({ activation: activation(null), userKey: null }, policy(true))).toBe("machine_proof")
  })

  test("an attestation verified on this heartbeat counts as fresh", () => {
    const stale = userKey({ binding: "asserted", attestedAt: new Date(NOW.getTime() - 48 * HOUR) }, true)
    expect(enrolledDeviceRefusal({ activation: null, userKey: stale }, policy(true))).toBeNull()
  })
})

describe("certifiedKeyFor", () => {
  test("certifies a user key with its machine device key thumbprint", () => {
    expect(certifiedKeyFor({ activation: null, userKey: userKey() }, NOW)).toMatchObject({
      userKeyId: "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
      binding: "machine_attested",
      deviceKeyThumbprint: "D".repeat(43),
    })
  })

  test("certifies a user-scoped device activation with the device key standing in for the user key", () => {
    expect(certifiedKeyFor({ activation: activation("user"), userKey: null }, NOW)).toEqual({
      userKeyId: ENROLLMENT,
      userKeyPub: "K".repeat(43),
      userKeyThumbprint: "D".repeat(43),
      enrollmentId: ENROLLMENT,
      deviceKeyThumbprint: "D".repeat(43),
      binding: "user_enrollment",
      attestedAt: null,
    })
  })

  test("issues nothing for proof-less requests or machine device keys", () => {
    expect(certifiedKeyFor({ activation: null, userKey: null }, NOW)).toBeNull()
    expect(certifiedKeyFor({ activation: activation("machine"), userKey: null }, NOW)).toBeNull()
    expect(certifiedKeyFor({ activation: activation(null), userKey: null }, NOW)).toBeNull()
  })
})

describe("RefusalSampler", () => {
  test("lets one event per key through per window", () => {
    const sampler = new RefusalSampler(60_000)
    expect(sampler.allow("a", 0)).toBe(true)
    expect(sampler.allow("a", 30_000)).toBe(false)
    expect(sampler.allow("b", 30_000)).toBe(true)
    expect(sampler.allow("a", 60_001)).toBe(true)
  })
})

describe("certificateSubject", () => {
  const PROVISIONED = "a1111111-1111-4111-8111-111111111111"

  test("names the provisioned user the engine binds its storage to, never the raw IdP subject", async () => {
    const lookups: string[] = []
    const lookup = async () => {
      lookups.push("lookup")
      return "b2222222-2222-4222-8222-222222222222"
    }
    expect(await certificateSubject({ activation: null, userKey: userKey() }, lookup)).toBe(PROVISIONED)
    expect(lookups).toEqual([])
    expect(await certificateSubject({ activation: activation("user"), userKey: null }, lookup)).toBe(
      "b2222222-2222-4222-8222-222222222222",
    )
  })

  test("issues no subject for a key without an owner or a caller that is not provisioned yet", async () => {
    expect(await certificateSubject({ activation: null, userKey: userKey({ userId: null }) }, async () => "x")).toBe(
      null,
    )
    expect(await certificateSubject({ activation: activation("user"), userKey: null }, async () => null)).toBeNull()
  })
})
