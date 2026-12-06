import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { checkUserKeyProof, type UserKeyProofDeps, type UserKeyRecord } from "./user-key-proof"

const TENANT = "11111111-1111-4111-8111-111111111111"
const FOREIGN = "22222222-2222-4222-8222-222222222222"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const OTHER_ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e30"
const KEY_ID = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const USER_A = "a1111111-1111-4111-8111-111111111111"
const USER_B = "b1111111-1111-4111-8111-111111111111"
const NOW = new Date("2027-01-15T08:00:00.000Z")
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)

const userKey = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const userKeyPub = ConfigSignature.base64UrlEncode(
  new Uint8Array(await crypto.subtle.exportKey("raw", userKey.publicKey)),
)
const makPair = (await crypto.subtle.generateKey(MachineAttestationKey.ALGORITHM, true, [
  "sign",
  "verify",
])) as CryptoKeyPair
const makJwk = await crypto.subtle.exportKey("jwk", makPair.publicKey)
const makPub: MachineAttestationKey.PublicKey = { kty: "EC", crv: "P-256", x: String(makJwk.x), y: String(makJwk.y) }
const athA = await UserKeyProtocol.ath("bearer-a")
const athB = await UserKeyProtocol.ath("bearer-b")

type State = {
  key: UserKeyRecord | null
  callerUserId: string | null
  nonces: Set<string>
  nonceDown: boolean
  blocked: boolean
  revokedForMismatch: Array<{ keyId: string; callerUserId: string | null }>
  attested: string[]
  touched: string[]
}

let state: State

function record(overrides: Partial<UserKeyRecord> = {}): UserKeyRecord {
  return {
    id: KEY_ID,
    tenantId: TENANT,
    activationId: ENROLLMENT,
    userId: USER_A,
    keyPub: userKeyPub,
    keyThumbprint: "T".repeat(43),
    binding: "asserted",
    status: "active",
    statusReason: null,
    attestedAt: null,
    lastSeenAt: null,
    closedAt: null,
    activation: {
      status: "active",
      revokedAt: null,
      makPub,
      makThumbprint: "M".repeat(43),
      deviceKeyThumbprint: "D".repeat(43),
    },
    ...overrides,
  }
}

function deps(): UserKeyProofDeps {
  return {
    now: () => NOW,
    findUserKey: async (id) => (state.key && state.key.id === id ? state.key : null),
    reserveNonce: async (_keyId, nonce) => {
      if (state.nonceDown) throw new Error("redis down")
      if (state.nonces.has(nonce)) return false
      state.nonces.add(nonce)
      return true
    },
    callerUserId: async () => state.callerUserId,
    revokeForSubjectMismatch: async (key, callerUserId) => {
      state.revokedForMismatch.push({ keyId: key.id, callerUserId })
    },
    isBlocked: async () => state.blocked,
    recordAttestation: async (key) => {
      state.attested.push(key.id)
    },
    touch: async (key) => {
      state.touched.push(key.id)
    },
  }
}

async function proof(
  options: {
    readonly purpose?: EnrollmentProtocol.DeviceProofPurpose
    readonly ath?: string
    readonly ts?: number
    readonly enrollmentId?: string
    readonly attest?: "valid" | "wrong-bearer"
  } = {},
) {
  const purpose = options.purpose ?? "config"
  const unsigned = {
    enrollmentId: options.enrollmentId ?? ENROLLMENT,
    userKeyId: KEY_ID,
    ts: options.ts ?? NOW_SECONDS,
    nonce: EnrollmentProtocol.newNonce(),
  }
  const ath = options.ath ?? (purpose === "relinquish" ? "" : athA)
  const signed = await UserKeyHeaders.signUserKeyProof(userKey.privateKey, purpose, unsigned, ath)
  const attestation = options.attest
    ? await UserKeyHeaders.signMakHeartbeat(makPair.privateKey, unsigned, options.attest === "valid" ? athA : athB)
    : null
  return { proof: signed, attestation }
}

beforeEach(() => {
  state = {
    key: record(),
    callerUserId: USER_A,
    nonces: new Set(),
    nonceDown: false,
    blocked: false,
    revokedForMismatch: [],
    attested: [],
    touched: [],
  }
})

const check = (
  built: { proof: UserKeyProtocol.UserKeyProof; attestation: string | null },
  purpose: EnrollmentProtocol.DeviceProofPurpose = "config",
  bearerHash: string = athA,
  tenantId = TENANT,
) => checkUserKeyProof(deps(), { ...built, purpose, tenantId, bearerHash })

describe("checkUserKeyProof", () => {
  test("verifies an active key for its own user and records that it was seen", async () => {
    const outcome = await check(await proof())
    expect(outcome).toMatchObject({ kind: "verified", key: { id: KEY_ID }, attested: false })
    expect(state.touched).toEqual([KEY_ID])
  })

  test("a foreign-tenant negative-control key and a mismatched enrolment id are invalid", async () => {
    state.key = record({ tenantId: FOREIGN })
    expect(await check(await proof())).toEqual({ kind: "invalid", reason: "foreign_tenant" })
    state.key = record()
    expect(await check(await proof({ enrollmentId: OTHER_ENROLLMENT }))).toEqual({
      kind: "invalid",
      reason: "enrollment_mismatch",
    })
    state.key = null
    expect(await check(await proof())).toEqual({ kind: "invalid", reason: "unknown_key" })
  })

  test("stale timestamps, another bearer and replayed nonces are refused", async () => {
    expect(await check(await proof({ ts: NOW_SECONDS - 301 }))).toEqual({ kind: "invalid", reason: "stale" })
    expect(await check(await proof(), "config", athB)).toEqual({ kind: "invalid", reason: "bad_signature" })
    expect(await check(await proof(), "bootstrap")).toEqual({ kind: "invalid", reason: "bad_signature" })
    const replayed = await proof()
    expect((await check(replayed)).kind).toBe("verified")
    expect(await check(replayed)).toEqual({ kind: "invalid", reason: "replayed_nonce" })
    state.nonceDown = true
    expect(await check(await proof())).toEqual({ kind: "unavailable" })
    expect(state.revokedForMismatch).toEqual([])
  })

  test("user A's key signing user B's bearer hash revokes the key as compromised", async () => {
    state.callerUserId = USER_B
    const outcome = await check(await proof({ ath: athB }), "config", athB)
    expect(outcome).toEqual({ kind: "invalid", reason: "subject_mismatch" })
    expect(state.revokedForMismatch).toEqual([{ keyId: KEY_ID, callerUserId: USER_B }])
  })

  test("a revoked key gets a v2 notice whose scope and re-register flag follow the cause", async () => {
    state.key = record({ status: "revoked", statusReason: "user_suspended", closedAt: NOW })
    expect(await check(await proof())).toMatchObject({ kind: "revoked", scope: "user_key", reregister: true })
    state.blocked = true
    state.key = record({ status: "revoked", statusReason: "admin", closedAt: NOW })
    expect(await check(await proof())).toMatchObject({ kind: "revoked", scope: "user_key", reregister: false })
    state.key = record({
      status: "revoked",
      statusReason: "machine_revoked",
      closedAt: NOW,
      activation: { ...record().activation, status: "revoked", revokedAt: NOW },
    })
    expect(await check(await proof())).toMatchObject({ kind: "revoked", scope: "machine", reregister: false })
  })

  test("superseded, expired and relinquished keys and unenrolled machines are refused without a notice", async () => {
    for (const status of ["superseded", "expired", "relinquished"] as const) {
      state.key = record({ status, closedAt: NOW })
      expect(await check(await proof())).toEqual({ kind: "invalid", reason: status })
    }
    state.key = record({ activation: { ...record().activation, status: "unenrolled" } })
    expect(await check(await proof())).toEqual({ kind: "invalid", reason: "unenrolled" })
  })

  test("a valid heartbeat MAK attestation refreshes the attestation", async () => {
    const outcome = await check(await proof({ purpose: "heartbeat", attest: "valid" }), "heartbeat")
    expect(outcome).toMatchObject({ kind: "verified", attested: true })
    expect(state.attested).toEqual([KEY_ID])
  })

  test("a present but invalid attestation, or one on a machine without a MAK, is refused, never ignored", async () => {
    expect(await check(await proof({ purpose: "heartbeat", attest: "wrong-bearer" }), "heartbeat")).toEqual({
      kind: "invalid",
      reason: "bad_attestation",
    })
    state.key = record({ activation: { ...record().activation, makPub: null, makThumbprint: null } })
    expect(await check(await proof({ purpose: "heartbeat", attest: "valid" }), "heartbeat")).toEqual({
      kind: "invalid",
      reason: "bad_attestation",
    })
    expect(state.attested).toEqual([])
  })

  test("relinquish proofs bind the empty bearer hash and skip the subject check", async () => {
    state.callerUserId = null
    const outcome = await check(await proof({ purpose: "relinquish" }), "relinquish", "")
    expect(outcome.kind).toBe("verified")
    expect(await check(await proof({ purpose: "relinquish" }), "relinquish", athA)).toEqual({
      kind: "invalid",
      reason: "bad_signature",
    })
  })
})
