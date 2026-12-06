import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { ApiError } from "#lib/server/api-utils.ts"
import type { UserKeyRecord } from "./user-key-proof"

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}))

const { DefinitiveAuthRefusal } = await import("#lib/server/definitive-auth-refusal.ts")
const { revokeOnDefinitiveRefusal } = await import("./definitive-refusal")
type Deps = import("./definitive-refusal").DefinitiveRefusalDeps

const TENANT = "11111111-1111-4111-8111-111111111111"
const FOREIGN = "22222222-2222-4222-8222-222222222222"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const KEY_ID = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const USER = "a1111111-1111-4111-8111-111111111111"
const SUBJECT = "idp-subject"
const BEARER = "bearer-token"

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const keyPub = ConfigSignature.base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)))

let key: UserKeyRecord
let callerUserId: string | null
let revoked: Array<{ tenantId: string; userId: string }>

function deps(): Deps {
  return {
    findUserKey: async (id) => (id === key.id ? key : null),
    reserveNonce: async () => true,
    callerUserId: async () => callerUserId,
    revokeUserKeys: async (tenantId, userId) => {
      revoked.push({ tenantId, userId })
    },
  }
}

async function request(bearer = BEARER, signWith = BEARER): Promise<Request> {
  const proof = await UserKeyHeaders.signUserKeyProof(
    pair.privateKey,
    "config",
    {
      enrollmentId: ENROLLMENT,
      userKeyId: KEY_ID,
      ts: Math.floor(Date.now() / 1000),
      nonce: EnrollmentProtocol.newNonce(),
    },
    await UserKeyProtocol.ath(signWith),
  )
  return new Request("https://console.example.com/api/v1/device/config", {
    headers: { authorization: `Bearer ${bearer}`, ...UserKeyHeaders.userKeyProofHeaders(proof, null) },
  })
}

const suspended = (tenantId = TENANT) =>
  new DefinitiveAuthRefusal(403, "suspended", "account_suspended", { tenantId, subject: SUBJECT })

beforeEach(() => {
  key = {
    id: KEY_ID,
    tenantId: TENANT,
    activationId: ENROLLMENT,
    userId: USER,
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
  callerUserId = USER
  revoked = []
})

afterAll(() => mock.restore())

describe("revokeOnDefinitiveRefusal", () => {
  test("a definitive refusal with a verified user-key proof revokes that subject's keys", async () => {
    expect(await revokeOnDefinitiveRefusal(deps(), await request(), "config", suspended())).toBe(true)
    expect(revoked).toEqual([{ tenantId: TENANT, userId: USER }])
  })

  test("a bare 401 from a bearer that failed verification never revokes", async () => {
    expect(
      await revokeOnDefinitiveRefusal(deps(), await request(), "config", new ApiError(401, "Authentication failed")),
    ).toBe(false)
    expect(await revokeOnDefinitiveRefusal(deps(), await request(), "config", new Error("jwks down"))).toBe(false)
    expect(revoked).toEqual([])
  })

  test("nothing is revoked without a proof, with a proof for another bearer, another user or another tenant", async () => {
    const plain = new Request("https://console.example.com/api/v1/device/config", {
      headers: { authorization: `Bearer ${BEARER}` },
    })
    expect(await revokeOnDefinitiveRefusal(deps(), plain, "config", suspended())).toBe(false)
    expect(await revokeOnDefinitiveRefusal(deps(), await request(BEARER, "other-bearer"), "config", suspended())).toBe(
      false,
    )
    callerUserId = "b1111111-1111-4111-8111-111111111111"
    expect(await revokeOnDefinitiveRefusal(deps(), await request(), "config", suspended())).toBe(false)
    callerUserId = USER
    expect(await revokeOnDefinitiveRefusal(deps(), await request(), "config", suspended(FOREIGN))).toBe(false)
    expect(revoked).toEqual([])
  })
})
