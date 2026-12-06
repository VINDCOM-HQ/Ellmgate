import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { UserKeyVerify } from "@vindcom/platform-core/enrollment/user-key-verify"
import {
  enroll,
  type ActivateInput,
  type ActivateResult,
  type EnrollDeps,
  type EnrollmentTokenRecord,
} from "./enroll-service"

const CONSOLE = "https://console.example.com"
const TENANT = "11111111-1111-4111-8111-111111111111"
const TOKEN_ID = "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
const NOW = new Date("2027-01-15T08:00:00.000Z")
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)

const enrollmentKey = await EnrollmentProtocol.deriveEnrollmentKey(EnrollmentProtocol.generateSecret())
const signingPair = await ConfigSignature.generateKeyPair()
const signingPrivate = await ConfigSignature.importPrivateKey(signingPair.privateKeyPkcs8)

type Mak = { readonly pub: MachineAttestationKey.PublicKey; readonly privateKey: CryptoKey }

async function makKey(): Promise<Mak> {
  const pair = (await crypto.subtle.generateKey(MachineAttestationKey.ALGORITHM, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
  return { pub: { kty: "EC", crv: "P-256", x: String(jwk.x), y: String(jwk.y) }, privateKey: pair.privateKey }
}

async function deviceKey(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  return ConfigSignature.base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)))
}

type V2Options = {
  readonly mak?: Mak | null
  readonly protection?: MachineAttestationKey.Protection
  readonly proofMak?: Mak | null
  readonly possessionMak?: Mak
  readonly key?: Uint8Array
}

async function v2Request(options: V2Options = {}): Promise<UserKeyProtocol.EnrollRequestV2> {
  const deviceKeyPub = await deviceKey()
  const nonce = EnrollmentProtocol.newNonce()
  const mak = options.mak === undefined ? await makKey() : options.mak
  const protection = options.protection ?? "tpm"
  const proofMak = options.proofMak === undefined ? mak : options.proofMak
  const proofThumbprint = proofMak ? await MachineAttestationKey.thumbprint(proofMak.pub) : null
  const clientProof = await UserKeyProtocol.computeClientProofV2(options.key ?? enrollmentKey, {
    consoleUrl: CONSOLE,
    nonce,
    deviceKeyPub,
    makThumbprint: proofThumbprint,
    makProtection: proofMak ? protection : null,
  })
  const base = { v: 2 as const, tokenId: TOKEN_ID, consoleUrl: CONSOLE, nonce, deviceKeyPub, clientProof }
  if (!mak) return base
  const signer = options.possessionMak ?? mak
  const possession = await MachineAttestationKey.sign(
    signer.privateKey,
    UserKeyProtocol.makPossessionMessage({
      consoleUrl: CONSOLE,
      nonce,
      deviceKeyPub,
      makThumbprint: await MachineAttestationKey.thumbprint(mak.pub),
    }),
  )
  return { ...base, mak: { pub: mak.pub, protection, possession } }
}

function token(overrides: Partial<EnrollmentTokenRecord> = {}): EnrollmentTokenRecord {
  return {
    id: TOKEN_ID,
    tenantId: TENANT,
    tokenClass: "bulk",
    enrollmentKeyEnc: "ek2:sealed",
    revoked: false,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    maxActivations: 10,
    activationCount: 0,
    makRequirement: "optional",
    ...overrides,
  }
}

type State = {
  token: EnrollmentTokenRecord
  nonces: Set<string>
  activations: ActivateInput[]
  activateResult: Extract<ActivateResult, { ok: false }> | null
  boundMaks: Set<string>
}

let state: State

function deps(): EnrollDeps {
  return {
    canonicalConsoleUrl: () => CONSOLE,
    now: () => NOW,
    findToken: async (tokenId) => (state.token.id === tokenId ? state.token : null),
    openKey: async () => enrollmentKey,
    reserveNonce: async (nonce) => {
      if (state.nonces.has(nonce)) return false
      state.nonces.add(nonce)
      return true
    },
    makInUse: async (thumbprint) => state.boundMaks.has(thumbprint),
    activate: async (input, activationId) => {
      state.activations.push(input)
      return state.activateResult ?? { ok: true, activationId }
    },
    loadSigner: async (tenantId) => ({
      key: { kid: signingPair.kid, publicKey: signingPair.publicKey },
      chain: [],
      sign: (input) =>
        ConfigSignature.sign({
          privateKey: signingPrivate,
          kid: signingPair.kid,
          typ: "enrollment",
          tenantId,
          userId: input.enrollmentId,
          version: input.version,
          rawBody: input.rawBody,
          nonce: input.nonce,
          audience: input.audience,
          ttlSeconds: EnrollmentProtocol.RESPONSE_TTL_SECONDS,
          nowSeconds: NOW_SECONDS,
        }),
    }),
  }
}

beforeEach(() => {
  state = {
    token: token(),
    nonces: new Set(),
    activations: [],
    activateResult: null,
    boundMaks: new Set(),
  }
})

describe("enroll v2 with a machine attestation key", () => {
  test("binds the MAK, marks the activation as a machine enrolment and answers a verifiable v2 response", async () => {
    const mak = await makKey()
    const body = await v2Request({ mak, protection: "software" })
    const outcome = await enroll(deps(), body, { clientAddress: "203.0.113.7" })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const makThumbprint = await MachineAttestationKey.thumbprint(mak.pub)
    const verified = await UserKeyVerify.verifyEnrollResponseV2({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      consoleUrl: CONSOLE,
      nonce: body.nonce,
      deviceKeyThumbprint: await EnrollmentProtocol.deviceKeyThumbprint(body.deviceKeyPub),
      enrollmentKey,
      makThumbprint,
      nowSeconds: NOW_SECONDS,
    })
    expect(verified).toMatchObject({ v: 2, enrollmentId: outcome.activationId, makThumbprint })
    expect(state.activations[0]?.mak).toEqual({ pub: mak.pub, thumbprint: makThumbprint, protection: "software" })
  })

  test("a v2 request without a MAK behaves like v1 but answers v2 with a null thumbprint", async () => {
    const body = await v2Request({ mak: null })
    const outcome = await enroll(deps(), body, { clientAddress: "a" })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const verified = await UserKeyVerify.verifyEnrollResponseV2({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      consoleUrl: CONSOLE,
      nonce: body.nonce,
      deviceKeyThumbprint: await EnrollmentProtocol.deviceKeyThumbprint(body.deviceKeyPub),
      enrollmentKey,
      makThumbprint: null,
      nowSeconds: NOW_SECONDS,
    })
    expect(verified?.makThumbprint).toBeNull()
    expect(state.activations[0]?.mak).toBeNull()
  })

  test("a relaying host that swaps in its own MAK fails the token-derived client proof", async () => {
    const victim = await makKey()
    const attacker = await makKey()
    const body = await v2Request({ mak: attacker, proofMak: victim })
    expect(await enroll(deps(), body, { clientAddress: "a" })).toMatchObject({ ok: false, reason: "bad_proof" })
    expect(state.activations).toEqual([])
  })

  test("changing the reported protection after the client proof was computed is refused", async () => {
    const body = await v2Request({ protection: "software" })
    const tampered = { ...body, mak: { ...body.mak!, protection: "tpm" as const } }
    expect(await enroll(deps(), tampered, { clientAddress: "a" })).toMatchObject({ ok: false, reason: "bad_proof" })
  })

  test("a possession signature made by another key is refused before the nonce is reserved", async () => {
    const body = await v2Request({ possessionMak: await makKey() })
    expect(await enroll(deps(), body, { clientAddress: "a" })).toMatchObject({
      ok: false,
      reason: "mak_possession_failed",
      tenantId: TENANT,
    })
    expect(state.nonces.size).toBe(0)
  })

  test("a MAK already bound to another activation is refused", async () => {
    const mak = await makKey()
    state.boundMaks.add(await MachineAttestationKey.thumbprint(mak.pub))
    expect(await enroll(deps(), await v2Request({ mak }), { clientAddress: "a" })).toMatchObject({
      ok: false,
      reason: "mak_reused",
    })
    expect(state.nonces.size).toBe(0)
  })

  test("a MAK that loses the race inside the transaction is reported as reused", async () => {
    state.activateResult = { ok: false, reason: "mak_reused" }
    expect(await enroll(deps(), await v2Request(), { clientAddress: "a" })).toMatchObject({
      ok: false,
      reason: "mak_reused",
    })
  })

  test("a token that requires a MAK refuses v1 and v2 without a MAK whatever the client does", async () => {
    state.token = token({ makRequirement: "required" })
    const deviceKeyPub = await deviceKey()
    const nonce = EnrollmentProtocol.newNonce()
    const v1 = {
      v: 1 as const,
      tokenId: TOKEN_ID,
      consoleUrl: CONSOLE,
      nonce,
      deviceKeyPub,
      clientProof: await EnrollmentProtocol.computeClientProof(enrollmentKey, {
        consoleUrl: CONSOLE,
        nonce,
        deviceKeyPub,
      }),
    }
    expect(await enroll(deps(), v1, { clientAddress: "a" })).toMatchObject({ ok: false, reason: "mak_required" })
    expect(await enroll(deps(), await v2Request({ mak: null }), { clientAddress: "a" })).toMatchObject({
      ok: false,
      reason: "mak_required",
    })
    expect((await enroll(deps(), await v2Request(), { clientAddress: "a" })).ok).toBe(true)
    expect(state.activations).toHaveLength(1)
  })

  test("an unknown token still costs a decoy MAC for v2 requests", async () => {
    state.token = token({ id: "00000000-0000-4000-8000-000000000000" })
    expect(await enroll(deps(), await v2Request(), { clientAddress: "a" })).toEqual({
      ok: false,
      reason: "unknown_token",
    })
  })
})
