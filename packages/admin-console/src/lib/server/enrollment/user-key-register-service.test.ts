import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { UserKeyVerify } from "@vindcom/platform-core/enrollment/user-key-verify"
import { DEFAULT_USER_KEY_POLICY } from "./user-key-policy"
import { userKeySigner } from "./user-key-signing"
import {
  registerUserKey,
  registrationNoticeKeyId,
  type PersistInput,
  type PersistResult,
  type RegisterActivation,
  type RegisterDeps,
} from "./user-key-register-service"

const CONSOLE = "https://console.example.com"
const TENANT = "11111111-1111-4111-8111-111111111111"
const FOREIGN = "22222222-2222-4222-8222-222222222222"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const USER = "a1111111-1111-4111-8111-111111111111"
const NEW_KEY = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const SUBJECT = "idp-subject-a"
const BEARER_A = "eyJ.bearer-a.sig"
const BEARER_B = "eyJ.bearer-b.sig"
const NOW = new Date("2027-01-15T08:00:00.000Z")
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)

const signingPair = await ConfigSignature.generateKeyPair()
const signingKey = await ConfigSignature.importPrivateKey(signingPair.privateKeyPkcs8)
const anchor: ConfigSignature.TrustAnchor = {
  v: 1,
  tenantId: TENANT,
  keys: [{ kid: signingPair.kid, publicKey: signingPair.publicKey }],
}

async function edKey() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  const pub = ConfigSignature.base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)))
  return { pub, privateKey: pair.privateKey, thumbprint: await UserKeyProtocol.userKeyThumbprint(pub) }
}

async function makKey() {
  const pair = (await crypto.subtle.generateKey(MachineAttestationKey.ALGORITHM, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
  const pub: MachineAttestationKey.PublicKey = { kty: "EC", crv: "P-256", x: String(jwk.x), y: String(jwk.y) }
  return { pub, privateKey: pair.privateKey }
}

const deviceKey = await edKey()
const mak = await makKey()
const osAccount = ConfigSignature.base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))

type Built = { readonly request: UserKeyProtocol.RegisterRequest; readonly key: Awaited<ReturnType<typeof edKey>> }

async function build(
  options: {
    readonly bearer?: string
    readonly cosign?: "none" | "valid" | "other-bearer" | "other-mak"
    readonly ts?: number
    readonly consoleUrl?: string
    readonly enrollmentId?: string
  } = {},
): Promise<Built> {
  const key = await edKey()
  const input: UserKeyProtocol.RegisterInput = {
    consoleUrl: options.consoleUrl ?? CONSOLE,
    enrollmentId: options.enrollmentId ?? ENROLLMENT,
    userKeyPub: key.pub,
    osAccount,
    ts: options.ts ?? NOW_SECONDS,
    nonce: EnrollmentProtocol.newNonce(),
  }
  const ath = await UserKeyProtocol.ath(options.bearer ?? BEARER_A)
  const proof = await UserKeyProtocol.signRegisterProof(key.privateKey, input, ath)
  const cosign = options.cosign ?? "none"
  if (cosign === "none") return { key, request: { v: 1, ...input, proof, reported: { platform: "windows" } } }
  const cosignAth = cosign === "other-bearer" ? await UserKeyProtocol.ath(BEARER_B) : ath
  const signer = cosign === "other-mak" ? (await makKey()).privateKey : mak.privateKey
  const makCosign = await UserKeyProtocol.signMakCosign(signer, input, cosignAth)
  return { key, request: { v: 1, ...input, proof, makCosign } }
}

type State = {
  activation: RegisterActivation | null
  blocked: boolean
  usedThumbprints: Set<string>
  nonces: Set<string>
  nonceDown: boolean
  signerDown: boolean
  persisted: PersistInput[]
  persistResult: PersistResult
  targetsAllowed: boolean
  targetCalls: Array<{ subject: string; enrollmentId: string; attested: boolean }>
}

let state: State

function activation(overrides: Partial<RegisterActivation> = {}): RegisterActivation {
  return {
    id: ENROLLMENT,
    tenantId: TENANT,
    status: "active",
    deviceKeyThumbprint: deviceKey.thumbprint,
    makPub: mak.pub,
    revokedAt: null,
    scope: "machine",
    ...overrides,
  }
}

function deps(): RegisterDeps {
  return {
    now: () => NOW,
    canonicalConsoleUrl: () => CONSOLE,
    findActivation: async (id) => (state.activation && state.activation.id === id ? state.activation : null),
    isBlocked: async () => state.blocked,
    thumbprintInUse: async (thumbprint) => state.usedThumbprints.has(thumbprint),
    reserveNonce: async (_enrollmentId, nonce) => {
      if (state.nonceDown) throw new Error("redis down")
      if (state.nonces.has(nonce)) return false
      state.nonces.add(nonce)
      return true
    },
    loadSigner: async (tenantId) => {
      if (state.signerDown) throw new Error("dek unavailable")
      return userKeySigner(tenantId, { kid: signingPair.kid, privateKey: signingKey, chain: [] }, () => NOW_SECONDS)
    },
    loadPolicy: async () => DEFAULT_USER_KEY_POLICY,
    persist: async (input) => {
      state.persisted.push(input)
      return state.persistResult
    },
    allowTargets: async (input) => {
      state.targetCalls.push(input)
      return state.targetsAllowed
    },
  }
}

const caller = (bearer = BEARER_A) => ({
  tenantId: TENANT,
  subject: SUBJECT,
  user: { kind: "existing" as const, id: USER },
  bearer,
  clientAddress: "203.0.113.5",
})

beforeEach(() => {
  state = {
    activation: activation(),
    blocked: false,
    usedThumbprints: new Set(),
    nonces: new Set(),
    nonceDown: false,
    signerDown: false,
    persisted: [],
    persistResult: { ok: true, userKeyId: NEW_KEY, supersedes: null, userId: USER },
    targetsAllowed: true,
    targetCalls: [],
  }
})

describe("registerUserKey", () => {
  test("registers an asserted key for the bearer's user and answers a bound response with a device cert", async () => {
    const { request, key } = await build()
    const outcome = await registerUserKey(deps(), request, caller())
    expect(outcome.kind).toBe("registered")
    if (outcome.kind !== "registered") return
    const body = await UserKeyVerify.verifyRegisterResponse({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      anchor,
      nonce: request.nonce,
      userKeyThumbprint: key.thumbprint,
      enrollmentId: ENROLLMENT,
      nowSeconds: NOW_SECONDS,
    })
    expect(body).toMatchObject({ userKeyId: NEW_KEY, binding: "asserted", attestedAt: null, supersedes: null })
    const certValue = `${body!.deviceCert.body}.${body!.deviceCert.signature}`
    const cert = await UserKeyVerify.verifyDeviceCert({
      value: certValue,
      anchor,
      subject: USER,
      nowSeconds: NOW_SECONDS,
    })
    expect(cert).toMatchObject({ binding: "asserted", deviceKeyThumbprint: deviceKey.thumbprint })
    expect(
      await UserKeyVerify.verifyDeviceCert({ value: certValue, anchor, subject: SUBJECT, nowSeconds: NOW_SECONDS }),
    ).toBeNull()
    expect(state.persisted[0]).toMatchObject({
      tenantId: TENANT,
      activationId: ENROLLMENT,
      user: { kind: "existing", id: USER },
      osAccount,
      keyPub: key.pub,
      keyThumbprint: key.thumbprint,
      binding: "asserted",
      attestedAt: null,
      platform: "windows",
    })
  })

  test("an unprovisioned caller is provisioned only inside the registration and the cert names the new user", async () => {
    const provisionedId = "b2222222-2222-4222-8222-222222222222"
    state.blocked = true
    state.persistResult = { ok: true, userKeyId: NEW_KEY, supersedes: null, userId: provisionedId }
    const { request } = await build()
    const outcome = await registerUserKey(deps(), request, {
      ...caller(),
      user: { kind: "provision", subject: SUBJECT, email: "a@example.test" },
    })
    expect(outcome.kind).toBe("registered")
    if (outcome.kind !== "registered") return
    expect(state.persisted[0]?.user).toEqual({ kind: "provision", subject: SUBJECT, email: "a@example.test" })
    const body = await UserKeyVerify.verifyRegisterResponse({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      anchor,
      nonce: request.nonce,
      userKeyThumbprint: outcome.keyThumbprint,
      enrollmentId: ENROLLMENT,
      nowSeconds: NOW_SECONDS,
    })
    const certValue = `${body!.deviceCert.body}.${body!.deviceCert.signature}`
    expect(
      await UserKeyVerify.verifyDeviceCert({
        value: certValue,
        anchor,
        subject: provisionedId,
        nowSeconds: NOW_SECONDS,
      }),
    ).not.toBeNull()
  })

  test("an unprovisioned caller whose proof fails is never provisioned", async () => {
    const { request } = await build({ bearer: BEARER_B })
    const outcome = await registerUserKey(deps(), request, {
      ...caller(),
      user: { kind: "provision", subject: SUBJECT, email: "a@example.test" },
    })
    expect(outcome).toMatchObject({ kind: "refused", reason: "bad_proof" })
    expect(state.persisted).toEqual([])
  })

  test("a valid MAK co-signature makes the key machine-attested", async () => {
    const { request } = await build({ cosign: "valid" })
    const outcome = await registerUserKey(deps(), request, caller())
    expect(outcome).toMatchObject({ kind: "registered", binding: "machine_attested" })
    expect(state.persisted[0]).toMatchObject({ binding: "machine_attested", attestedAt: NOW })
  })

  test("a co-signature on an activation without a MAK is refused, never downgraded to asserted", async () => {
    state.activation = activation({ makPub: null })
    const { request } = await build({ cosign: "valid" })
    expect(await registerUserKey(deps(), request, caller())).toMatchObject({
      kind: "refused",
      status: 401,
      reason: "mak_absent",
    })
    expect(state.persisted).toEqual([])
  })

  test("a co-signature bound to another bearer or made by another MAK is refused", async () => {
    for (const cosign of ["other-bearer", "other-mak"] as const) {
      const { request } = await build({ cosign })
      expect(await registerUserKey(deps(), request, caller())).toMatchObject({ kind: "refused", reason: "bad_cosign" })
    }
    expect(state.nonces.size).toBe(0)
  })

  test("a co-signature lifted onto another user key or nonce is refused", async () => {
    const original = await build({ cosign: "valid" })
    const attacker = await build()
    const lifted = { ...attacker.request, makCosign: original.request.makCosign }
    expect(await registerUserKey(deps(), lifted, caller())).toMatchObject({ kind: "refused", reason: "bad_cosign" })
  })

  test("a proof bound to user A's bearer is refused with user B's bearer", async () => {
    const { request } = await build({ bearer: BEARER_A })
    expect(await registerUserKey(deps(), request, caller(BEARER_B))).toMatchObject({
      kind: "refused",
      status: 401,
      reason: "bad_proof",
    })
  })

  test("stale timestamps and other console URLs are refused", async () => {
    expect(await registerUserKey(deps(), (await build({ ts: NOW_SECONDS - 301 })).request, caller())).toMatchObject({
      reason: "stale",
    })
    expect(await registerUserKey(deps(), (await build({ ts: NOW_SECONDS + 301 })).request, caller())).toMatchObject({
      reason: "stale",
    })
    const other = await build({ consoleUrl: "https://other.example.com" })
    expect(await registerUserKey(deps(), other.request, caller())).toMatchObject({ reason: "console_mismatch" })
  })

  test("a foreign-tenant negative-control activation is refused like an unknown one", async () => {
    state.activation = activation({ tenantId: FOREIGN })
    const foreign = await registerUserKey(deps(), (await build()).request, caller())
    expect(foreign).toMatchObject({ kind: "refused", status: 401, reason: "foreign_tenant" })
    state.activation = null
    const unknown = await registerUserKey(deps(), (await build()).request, caller())
    expect(unknown).toMatchObject({ kind: "refused", status: 401, reason: "unknown_activation" })
  })

  test("a bot host replica activation never accepts a user key and looks unknown", async () => {
    state.activation = activation({ scope: "bot_replica" })
    const outcome = await registerUserKey(deps(), (await build()).request, caller())
    expect(outcome).toMatchObject({ kind: "refused", status: 401, reason: "unknown_activation" })
  })

  test("unenrolled activations are refused", async () => {
    state.activation = activation({ status: "unenrolled" })
    expect(await registerUserKey(deps(), (await build()).request, caller())).toMatchObject({ reason: "unenrolled" })
  })

  test("a revoked activation answers a signed machine-scope notice only after the proof verifies", async () => {
    state.activation = activation({ status: "revoked", revokedAt: new Date(NOW.getTime() - 60_000) })
    const { request, key } = await build()
    const outcome = await registerUserKey(deps(), request, caller())
    expect(outcome.kind).toBe("revoked")
    if (outcome.kind !== "revoked") return
    const notice = await UserKeyVerify.verifyRevocationNoticeV2({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      anchor,
      proofNonce: request.nonce,
      userKeyThumbprint: key.thumbprint,
      userKeyId: await registrationNoticeKeyId(key.thumbprint),
      enrollmentId: ENROLLMENT,
      nowSeconds: NOW_SECONDS,
    })
    expect(notice).toMatchObject({ scope: "machine", reregister: false })
    const wrongBearer = await registerUserKey(deps(), (await build()).request, caller(BEARER_B))
    expect(wrongBearer).toMatchObject({ kind: "refused", reason: "bad_proof" })
  })

  test("an admin block refuses with 403 before the nonce is used", async () => {
    state.blocked = true
    expect(await registerUserKey(deps(), (await build()).request, caller())).toMatchObject({
      kind: "refused",
      status: 403,
      reason: "blocked",
    })
    expect(state.nonces.size).toBe(0)
  })

  test("a thumbprint used before, in any status, is refused", async () => {
    const built = await build()
    state.usedThumbprints.add(built.key.thumbprint)
    expect(await registerUserKey(deps(), built.request, caller())).toMatchObject({ reason: "key_reused" })
  })

  test("a replayed nonce is refused and a missing nonce store fails closed", async () => {
    const { request } = await build()
    expect((await registerUserKey(deps(), request, caller())).kind).toBe("registered")
    expect(await registerUserKey(deps(), request, caller())).toMatchObject({ status: 401, reason: "replayed_nonce" })
    state.nonceDown = true
    expect(await registerUserKey(deps(), (await build()).request, caller())).toMatchObject({
      status: 503,
      reason: "nonce_store_unavailable",
    })
  })

  test("a signing key that cannot be loaded fails before the nonce is reserved", async () => {
    state.signerDown = true
    expect(await registerUserKey(deps(), (await build()).request, caller())).toMatchObject({
      status: 503,
      reason: "signing_unavailable",
    })
    expect(state.nonces.size).toBe(0)
  })

  test("refusals raised in the transaction map to their status codes", async () => {
    const cases: ReadonlyArray<[PersistResult, number, string]> = [
      [{ ok: false, reason: "cap_reached" }, 409, "cap_reached"],
      [{ ok: false, reason: "blocked" }, 403, "blocked"],
      [{ ok: false, reason: "key_reused" }, 401, "key_reused"],
      [{ ok: false, reason: "activation_inactive" }, 401, "activation_inactive"],
      [{ ok: false, reason: "suspended" }, 403, "suspended"],
      [{ ok: false, reason: "user_limit" }, 409, "user_limit"],
      [{ ok: false, reason: "busy" }, 503, "busy"],
    ]
    for (const [result, status, reason] of cases) {
      state.persistResult = result
      expect(await registerUserKey(deps(), (await build()).request, caller())).toMatchObject({ status, reason })
    }
  })

  test("per-subject and per-machine rate limits are consumed only after the proofs verify", async () => {
    await registerUserKey(deps(), (await build({ bearer: BEARER_B })).request, caller())
    await registerUserKey(deps(), (await build({ cosign: "other-mak" })).request, caller())
    expect(state.targetCalls).toEqual([])
    state.targetsAllowed = false
    expect(await registerUserKey(deps(), (await build({ cosign: "valid" })).request, caller())).toMatchObject({
      kind: "refused",
      status: 429,
      reason: "rate_limited",
    })
    expect(state.targetCalls).toEqual([{ subject: SUBJECT, enrollmentId: ENROLLMENT, attested: true }])
    expect(state.nonces.size).toBe(0)
  })

  test("a superseded predecessor is named in the response", async () => {
    state.persistResult = {
      ok: true,
      userKeyId: NEW_KEY,
      supersedes: "8a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
      userId: USER,
    }
    const outcome = await registerUserKey(deps(), (await build()).request, caller())
    expect(outcome.kind === "registered" && JSON.parse(outcome.rawBody).supersedes).toBe(
      "8a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    )
  })
})
