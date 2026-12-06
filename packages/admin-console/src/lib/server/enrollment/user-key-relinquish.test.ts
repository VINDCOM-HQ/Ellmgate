import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import type { UserKeyProofDeps, UserKeyRecord } from "./user-key-proof"
import { relinquishUserKey, type RelinquishDeps } from "./user-key-relinquish"

const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const KEY_ID = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const keyPub = ConfigSignature.base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)))

let key: UserKeyRecord | null
let closed: Array<{ id: string; reason: string }>
let nonces: Set<string>
let allowed: boolean
let allowCalls: string[]

function proofDeps(): UserKeyProofDeps {
  return {
    now: () => new Date(),
    findUserKey: async (id) => (key && key.id === id ? key : null),
    reserveNonce: async (_id, nonce) => {
      if (nonces.has(nonce)) return false
      nonces.add(nonce)
      return true
    },
    callerUserId: async () => null,
    revokeForSubjectMismatch: async () => {},
    isBlocked: async () => false,
    recordAttestation: async () => {},
    touch: async () => {},
  }
}

function deps(): RelinquishDeps {
  return {
    findUserKey: async (id) => (key && key.id === id ? key : null),
    proofDeps: () => proofDeps(),
    close: async (record, reason) => {
      closed.push({ id: record.id, reason })
    },
    allow: async (userKeyId) => {
      allowCalls.push(userKeyId)
      return allowed
    },
  }
}

async function headers(purpose: EnrollmentProtocol.DeviceProofPurpose = "relinquish", ath = ""): Promise<Headers> {
  const proof = await UserKeyHeaders.signUserKeyProof(
    pair.privateKey,
    purpose,
    {
      enrollmentId: ENROLLMENT,
      userKeyId: KEY_ID,
      ts: Math.floor(Date.now() / 1000),
      nonce: EnrollmentProtocol.newNonce(),
    },
    ath,
  )
  return new Headers(UserKeyHeaders.userKeyProofHeaders(proof, null))
}

beforeEach(() => {
  key = {
    id: KEY_ID,
    tenantId: TENANT,
    activationId: ENROLLMENT,
    userId: "a1111111-1111-4111-8111-111111111111",
    keyPub,
    keyThumbprint: "T".repeat(43),
    binding: "asserted",
    status: "active",
    statusReason: null,
    attestedAt: null,
    lastSeenAt: null,
    closedAt: null,
    activation: { status: "active", revokedAt: null, makPub: null, makThumbprint: null, deviceKeyThumbprint: null },
  }
  closed = []
  nonces = new Set()
  allowed = true
  allowCalls = []
})

describe("relinquishUserKey", () => {
  test("relinquishes an active key with the reason the engine reported and answers revoked", async () => {
    expect(await relinquishUserKey(deps(), await headers(), {})).toEqual({
      kind: "relinquished",
      tenantId: TENANT,
      response: { state: "revoked", userKeyId: KEY_ID },
      changed: true,
    })
    expect(await relinquishUserKey(deps(), await headers(), { reason: "idp_refused" })).toMatchObject({
      kind: "relinquished",
    })
    expect(closed).toEqual([
      { id: KEY_ID, reason: "relinquished" },
      { id: KEY_ID, reason: "idp_refused" },
    ])
  })

  test("the per-key rate limit is consumed only after the proof verifies", async () => {
    await relinquishUserKey(deps(), await headers("heartbeat", await UserKeyProtocol.ath("b")), {})
    expect(allowCalls).toEqual([])
    allowed = false
    expect(await relinquishUserKey(deps(), await headers(), {})).toMatchObject({ kind: "refused", status: 429 })
    expect(allowCalls).toEqual([KEY_ID])
    expect(closed).toEqual([])
  })

  test("is idempotent for a key that is already closed and never blocks", async () => {
    key = { ...key!, status: "revoked", statusReason: "admin", closedAt: new Date() }
    expect(await relinquishUserKey(deps(), await headers(), {})).toMatchObject({ kind: "relinquished", changed: false })
    expect(closed).toEqual([])
  })

  test("refuses missing or device proofs, proofs for another purpose, a bearer hash, unknown keys and replays", async () => {
    expect(await relinquishUserKey(deps(), new Headers(), {})).toMatchObject({ kind: "refused", status: 401 })
    expect(
      await relinquishUserKey(deps(), await headers("heartbeat", await UserKeyProtocol.ath("b")), {}),
    ).toMatchObject({
      kind: "refused",
    })
    const replay = await headers()
    expect((await relinquishUserKey(deps(), replay, {})).kind).toBe("relinquished")
    expect(await relinquishUserKey(deps(), replay, {})).toMatchObject({ kind: "refused", status: 401 })
    key = null
    expect(await relinquishUserKey(deps(), await headers(), {})).toMatchObject({ kind: "refused", status: 401 })
  })
})
