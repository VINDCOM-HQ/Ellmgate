import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { UserKeyVerify } from "@vindcom/platform-core/enrollment/user-key-verify"
import type { DeviceActivation, DeviceProofOutcome } from "./device-proof"
import { userKeySigner } from "./user-key-signing"
import {
  attestMachine,
  type AttestDeps,
  type AttestPersistInput,
  type AttestPersistResult,
} from "./machine-attestation-service"

const CONSOLE = "https://console.example.com"
const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const NOW = new Date("2027-01-15T08:00:00.000Z")
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)

const signingPair = await ConfigSignature.generateKeyPair()
const signingKey = await ConfigSignature.importPrivateKey(signingPair.privateKeyPkcs8)
const anchor: ConfigSignature.TrustAnchor = {
  v: 1,
  tenantId: TENANT,
  keys: [{ kid: signingPair.kid, publicKey: signingPair.publicKey }],
}

const device = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const deviceKeyPub = ConfigSignature.base64UrlEncode(
  new Uint8Array(await crypto.subtle.exportKey("raw", device.publicKey)),
)
const deviceThumbprint = await EnrollmentProtocol.deviceKeyThumbprint(deviceKeyPub)

async function makKey() {
  const pair = (await crypto.subtle.generateKey(MachineAttestationKey.ALGORITHM, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
  const pub: MachineAttestationKey.PublicKey = { kty: "EC", crv: "P-256", x: String(jwk.x), y: String(jwk.y) }
  return { pub, privateKey: pair.privateKey }
}

type Mak = Awaited<ReturnType<typeof makKey>>

function activation(overrides: Partial<DeviceActivation> = {}): DeviceActivation {
  return {
    id: ENROLLMENT,
    tenantId: TENANT,
    status: "active",
    deviceKeyPub,
    deviceKeyThumbprint: deviceThumbprint,
    revokedAt: null,
    makThumbprint: null,
    scope: null,
    ...overrides,
  }
}

const proofNonce = () => EnrollmentProtocol.newNonce()

async function body(
  mak: Mak,
  nonce: string,
  options: {
    readonly protection?: MachineAttestationKey.Protection
    readonly replace?: boolean
    readonly authoriseMak?: Mak
    readonly authoriseProtection?: MachineAttestationKey.Protection
    readonly authoriseReplace?: boolean
    readonly possessionBy?: Mak
  } = {},
): Promise<UserKeyProtocol.MachineAttestationRequest> {
  const protection = options.protection ?? "tpm"
  const makThumbprint = await MachineAttestationKey.thumbprint(mak.pub)
  const possession = await MachineAttestationKey.sign(
    (options.possessionBy ?? mak).privateKey,
    UserKeyProtocol.makAttestMessage({
      consoleUrl: CONSOLE,
      enrollmentId: ENROLLMENT,
      proofNonce: nonce,
      deviceKeyThumbprint: deviceThumbprint,
      makThumbprint,
    }),
  )
  const authorisation = await UserKeyProtocol.signMakAttestAuthorisation(device.privateKey, {
    consoleUrl: CONSOLE,
    enrollmentId: ENROLLMENT,
    proofNonce: nonce,
    makThumbprint: await MachineAttestationKey.thumbprint((options.authoriseMak ?? mak).pub),
    protection: options.authoriseProtection ?? protection,
    replace: options.authoriseReplace ?? options.replace ?? false,
  })
  return {
    v: 1,
    mak: { pub: mak.pub, protection },
    possession,
    authorisation,
    ...(options.replace === undefined ? {} : { replace: options.replace }),
  }
}

type State = {
  proof: DeviceProofOutcome
  inUse: boolean
  persisted: AttestPersistInput[]
  persistResult: AttestPersistResult
  noticeSigned: number
  allowed: boolean
  allowCalls: string[]
}

let state: State

function verified(nonce: string, overrides: Partial<DeviceActivation> = {}): DeviceProofOutcome {
  return {
    kind: "verified",
    activation: activation(overrides),
    proof: { enrollmentId: ENROLLMENT, ts: NOW_SECONDS, nonce, signature: "A".repeat(86) },
  }
}

function deps(): AttestDeps {
  return {
    now: () => NOW,
    canonicalConsoleUrl: () => CONSOLE,
    checkProof: async () => state.proof,
    makInUseElsewhere: async () => state.inUse,
    loadSigner: async (tenantId) =>
      userKeySigner(tenantId, { kid: signingPair.kid, privateKey: signingKey, chain: [] }, () => NOW_SECONDS),
    persist: async (input) => {
      state.persisted.push(input)
      return state.persistResult
    },
    signRevocation: async () => {
      state.noticeSigned += 1
      return "envelope.signature"
    },
    allow: async (enrollmentId) => {
      state.allowCalls.push(enrollmentId)
      return state.allowed
    },
  }
}

beforeEach(() => {
  state = {
    proof: { kind: "absent" },
    inUse: false,
    persisted: [],
    persistResult: { ok: true, registeredAt: NOW, replaced: false },
    noticeSigned: 0,
    allowed: true,
    allowCalls: [],
  }
})

describe("attestMachine", () => {
  test("registers the MAK and answers a bound response the engine verifies against its anchor", async () => {
    const mak = await makKey()
    const nonce = proofNonce()
    state.proof = verified(nonce)
    const outcome = await attestMachine(deps(), new Headers(), await body(mak, nonce, { protection: "software" }))
    expect(outcome.kind).toBe("attested")
    if (outcome.kind !== "attested") return
    const makThumbprint = await MachineAttestationKey.thumbprint(mak.pub)
    const response = await UserKeyVerify.verifyMachineAttestationResponse({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      anchor,
      proofNonce: nonce,
      deviceKeyThumbprint: deviceThumbprint,
      enrollmentId: ENROLLMENT,
      makThumbprint,
      nowSeconds: NOW_SECONDS,
    })
    expect(response).toMatchObject({ enrollmentId: ENROLLMENT, makThumbprint })
    expect(state.persisted[0]).toMatchObject({
      tenantId: TENANT,
      activationId: ENROLLMENT,
      makThumbprint,
      protection: "software",
      replace: false,
    })
  })

  test("requires a verified device proof", async () => {
    const mak = await makKey()
    for (const proof of [
      { kind: "absent" },
      { kind: "invalid", reason: "bad_signature" },
    ] as const satisfies readonly DeviceProofOutcome[]) {
      state.proof = proof
      expect(await attestMachine(deps(), new Headers(), await body(mak, proofNonce()))).toMatchObject({
        kind: "refused",
        status: 401,
        code: "device_proof_failed",
      })
    }
    state.proof = { kind: "unavailable" }
    expect(await attestMachine(deps(), new Headers(), await body(mak, proofNonce()))).toMatchObject({ status: 503 })
  })

  test("the per-enrolment rate limit is consumed only after the device proof verifies", async () => {
    const mak = await makKey()
    state.proof = { kind: "invalid", reason: "bad_signature" }
    await attestMachine(deps(), new Headers(), await body(mak, proofNonce()))
    expect(state.allowCalls).toEqual([])
    const nonce = proofNonce()
    state.proof = verified(nonce)
    state.allowed = false
    expect(await attestMachine(deps(), new Headers(), await body(mak, nonce))).toMatchObject({
      kind: "refused",
      status: 429,
    })
    expect(state.allowCalls).toEqual([ENROLLMENT])
    expect(state.persisted).toEqual([])
  })

  test("a revoked activation gets the signed v1 notice and an unenrolled one is refused", async () => {
    const mak = await makKey()
    const nonce = proofNonce()
    state.proof = verified(nonce, { status: "revoked", revokedAt: NOW })
    const revoked = await attestMachine(deps(), new Headers(), await body(mak, nonce))
    expect(revoked.kind).toBe("respond")
    expect(state.noticeSigned).toBe(1)
    state.proof = verified(nonce, { status: "unenrolled" })
    expect(await attestMachine(deps(), new Headers(), await body(mak, nonce))).toMatchObject({ status: 401 })
  })

  test("an on-path party cannot swap the MAK, flip the protection or flip replace", async () => {
    const mak = await makKey()
    const attacker = await makKey()
    const nonce = proofNonce()
    state.proof = verified(nonce)
    const cases = [
      await body(attacker, nonce, { authoriseMak: mak }),
      await body(mak, nonce, { protection: "tpm", authoriseProtection: "software" }),
      await body(mak, nonce, { replace: true, authoriseReplace: false }),
    ]
    for (const request of cases) {
      expect(await attestMachine(deps(), new Headers(), request)).toMatchObject({
        kind: "refused",
        status: 401,
        reason: "authorisation_failed",
      })
    }
    expect(state.persisted).toEqual([])
  })

  test("a possession signature by another key, or one bound to another proof nonce, is refused", async () => {
    const mak = await makKey()
    const nonce = proofNonce()
    state.proof = verified(nonce)
    expect(
      await attestMachine(deps(), new Headers(), await body(mak, nonce, { possessionBy: await makKey() })),
    ).toMatchObject({ reason: "mak_possession_failed" })
    expect(await attestMachine(deps(), new Headers(), await body(mak, proofNonce()))).toMatchObject({
      kind: "refused",
      status: 401,
    })
  })

  test("a MAK bound to another activation is refused", async () => {
    const mak = await makKey()
    const nonce = proofNonce()
    state.proof = verified(nonce)
    state.inUse = true
    expect(await attestMachine(deps(), new Headers(), await body(mak, nonce))).toMatchObject({ reason: "mak_reused" })
  })

  test("a different MAK without replace is a conflict, and replace is passed through", async () => {
    const mak = await makKey()
    const nonce = proofNonce()
    state.proof = verified(nonce, { makThumbprint: "B".repeat(43) })
    state.persistResult = { ok: false, reason: "mak_already_registered" }
    expect(await attestMachine(deps(), new Headers(), await body(mak, nonce))).toMatchObject({
      kind: "refused",
      status: 409,
      code: "mak_already_registered",
    })
    state.persistResult = { ok: true, registeredAt: NOW, replaced: true }
    const replaced = await attestMachine(deps(), new Headers(), await body(mak, nonce, { replace: true }))
    expect(replaced.kind).toBe("attested")
    expect(state.persisted.at(-1)?.replace).toBe(true)
  })
})
