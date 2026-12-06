import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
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

const secret = EnrollmentProtocol.generateSecret()
const enrollmentKey = await EnrollmentProtocol.deriveEnrollmentKey(secret)
const signingPair = await ConfigSignature.generateKeyPair()
const signingPrivate = await ConfigSignature.importPrivateKey(signingPair.privateKeyPkcs8)

async function deviceKey() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  return ConfigSignature.base64UrlEncode(raw)
}

async function request(overrides: Partial<EnrollmentProtocol.EnrollRequest> = {}) {
  const deviceKeyPub = overrides.deviceKeyPub ?? (await deviceKey())
  const nonce = overrides.nonce ?? EnrollmentProtocol.newNonce()
  const consoleUrl = overrides.consoleUrl ?? CONSOLE
  const clientProof =
    overrides.clientProof ??
    (await EnrollmentProtocol.computeClientProof(enrollmentKey, { consoleUrl, nonce, deviceKeyPub }))
  return {
    v: 1 as const,
    tokenId: TOKEN_ID,
    consoleUrl,
    nonce,
    deviceKeyPub,
    clientProof,
    reported: { hostname: "Build-Agent-07", platform: "linux" as const, arch: "x64" as const },
    ...overrides,
  }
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
  token: EnrollmentTokenRecord | null
  nonces: Set<string>
  nonceStoreDown: boolean
  activations: ActivateInput[]
  activateResult: Extract<ActivateResult, { ok: false }> | null
  openedKeys: number
  consoleUrl: string | null
}

let state: State

function deps(): EnrollDeps {
  return {
    canonicalConsoleUrl: () => state.consoleUrl,
    now: () => NOW,
    findToken: async (tokenId) => (state.token && state.token.id === tokenId ? state.token : null),
    openKey: async () => {
      state.openedKeys += 1
      return enrollmentKey
    },
    reserveNonce: async (nonce) => {
      if (state.nonceStoreDown) throw new Error("redis down")
      if (state.nonces.has(nonce)) return false
      state.nonces.add(nonce)
      return true
    },
    activate: async (input, activationId) => {
      state.activations.push(input)
      return state.activateResult ?? { ok: true, activationId }
    },
    makInUse: async () => false,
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
          nowSeconds: Math.floor(NOW.getTime() / 1000),
        }),
    }),
  }
}

beforeEach(() => {
  state = {
    token: token(),
    nonces: new Set(),
    nonceStoreDown: false,
    activations: [],
    activateResult: null,
    openedKeys: 0,
    consoleUrl: CONSOLE,
  }
})

describe("enroll", () => {
  test("a valid request activates the device and returns a signed, proven response", async () => {
    const body = await request()
    const outcome = await enroll(deps(), body, { clientAddress: "203.0.113.7" })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const response = EnrollmentProtocol.EnrollResponse.parse(JSON.parse(outcome.rawBody))
    expect(response).toMatchObject({
      v: 1,
      enrollmentId: outcome.activationId,
      deploymentId: TENANT,
      consoleUrl: CONSOLE,
      signingKey: { kid: signingPair.kid, publicKey: signingPair.publicKey },
      issuedAt: NOW.toISOString(),
    })
    const thumbprint = await EnrollmentProtocol.deviceKeyThumbprint(body.deviceKeyPub)
    const verified = await ConfigSignature.verify({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: response.signingKey,
      expectedNonce: body.nonce,
      expectedAudience: thumbprint,
      nowSeconds: Math.floor(NOW.getTime() / 1000),
    })
    expect(verified.ok).toBe(true)
    expect(
      await EnrollmentProtocol.verifyServerProof(
        enrollmentKey,
        {
          enrollmentId: outcome.activationId,
          deploymentId: TENANT,
          kid: signingPair.kid,
          nonce: body.nonce,
          consoleUrl: CONSOLE,
        },
        response.serverProof,
      ),
    ).toBe(true)
    expect(state.activations).toEqual([
      {
        tokenId: TOKEN_ID,
        tenantId: TENANT,
        deviceKeyPub: body.deviceKeyPub,
        deviceKeyThumbprint: thumbprint,
        reported: { hostname: "build-agent-07", platform: "linux", arch: "x64", agentVersion: null },
        mak: null,
        clientAddress: "203.0.113.7",
        now: NOW,
      },
    ])
  })

  test("a proof computed over a non-canonical spelling of this console is refused", async () => {
    const outcome = await enroll(deps(), await request({ consoleUrl: "HTTPS://Console.Example.com:443/" }), {
      clientAddress: "a",
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).toBe("bad_proof")
  })

  const failures: ReadonlyArray<{ name: string; reason: string; arrange: () => void | Promise<void> }> = [
    { name: "unknown token", reason: "unknown_token", arrange: () => void (state.token = null) },
    { name: "revoked token", reason: "revoked", arrange: () => void (state.token = token({ revoked: true })) },
    {
      name: "expired token",
      reason: "expired",
      arrange: () => void (state.token = token({ expiresAt: new Date(NOW.getTime() - 1) })),
    },
    {
      name: "exhausted token",
      reason: "exhausted",
      arrange: () => void (state.token = token({ activationCount: 10 })),
    },
  ]

  for (const failure of failures) {
    test(`refuses a ${failure.name} without activating`, async () => {
      await failure.arrange()
      const outcome = await enroll(deps(), await request(), { clientAddress: "a" })
      expect(outcome).toMatchObject({ ok: false, reason: failure.reason })
      expect(state.activations).toEqual([])
    })
  }

  test("refuses a proof made with another token secret", async () => {
    const otherKey = await EnrollmentProtocol.deriveEnrollmentKey(EnrollmentProtocol.generateSecret())
    const base = await request()
    const forged = await EnrollmentProtocol.computeClientProof(otherKey, base)
    const outcome = await enroll(deps(), { ...base, clientProof: forged }, { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "bad_proof", tenantId: TENANT })
    expect(state.activations).toEqual([])
    expect(state.nonces.size).toBe(0)
  })

  test("refuses a request relayed through another origin even with a correct proof for that origin", async () => {
    const relayed = await request({ consoleUrl: "https://console.example.com.phish.test" })
    const outcome = await enroll(deps(), relayed, { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "origin_mismatch" })
    expect(state.openedKeys).toBe(0)
  })

  test("refuses a console URL that cannot be canonicalised", async () => {
    const outcome = await enroll(deps(), await request({ consoleUrl: "javascript:alert(1)" }), { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "origin_mismatch" })
  })

  test("refuses a replayed nonce", async () => {
    const body = await request()
    expect((await enroll(deps(), body, { clientAddress: "a" })).ok).toBe(true)
    const replay = await enroll(deps(), body, { clientAddress: "a" })
    expect(replay).toMatchObject({ ok: false, reason: "replayed_nonce" })
    expect(state.activations.length).toBe(1)
  })

  test("fails closed when the nonce store is unavailable", async () => {
    state.nonceStoreDown = true
    const outcome = await enroll(deps(), await request(), { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "nonce_store_unavailable" })
    expect(state.activations).toEqual([])
  })

  test("fails closed when the console URL is not configured", async () => {
    state.consoleUrl = null
    const outcome = await enroll(deps(), await request(), { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "console_misconfigured" })
  })

  test("passes through a refusal raised inside the activation transaction", async () => {
    state.activateResult = { ok: false, reason: "hourly_cap" }
    const outcome = await enroll(deps(), await request(), { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "hourly_cap", tenantId: TENANT, tokenId: TOKEN_ID })
  })

  test("refuses before activating when the signing key cannot be loaded", async () => {
    const broken: EnrollDeps = {
      ...deps(),
      loadSigner: async () => {
        throw new Error("dek unavailable")
      },
    }
    const outcome = await enroll(broken, await request(), { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "signing_unavailable" })
    expect(state.activations).toEqual([])
    expect(state.nonces.size).toBe(0)
  })

  test("refuses when the sealed key cannot be opened", async () => {
    const broken: EnrollDeps = {
      ...deps(),
      openKey: async () => {
        throw new Error("unreadable")
      },
    }
    const outcome = await enroll(broken, await request(), { clientAddress: "a" })
    expect(outcome).toMatchObject({ ok: false, reason: "key_unreadable" })
  })

  test("drops reported details when none are supplied", async () => {
    const { reported: _reported, ...body } = await request()
    const outcome = await enroll(deps(), body, { clientAddress: "a" })
    expect(outcome.ok).toBe(true)
    expect(state.activations[0]?.reported).toBeNull()
  })
})

describe("bot host replica registration tokens", () => {
  beforeEach(() => {
    state.token = token({ tokenClass: "bot_replica", maxActivations: 8 })
  })

  test("a valid registration enrols the replica through the normal protocol", async () => {
    const outcome = await enroll(deps(), await request(), { clientAddress: "203.0.113.4" })
    expect(outcome.ok).toBe(true)
    expect(state.activations).toHaveLength(1)
  })

  test("a bad client proof is refused before anything is written", async () => {
    const bad = await request({ clientProof: ConfigSignature.base64UrlEncode(new Uint8Array(32)) })
    expect(await enroll(deps(), bad, { clientAddress: "x" })).toMatchObject({ ok: false, reason: "bad_proof" })
    expect(state.activations).toEqual([])
  })

  test("an expired registration token is refused", async () => {
    state.token = token({ tokenClass: "bot_replica", expiresAt: new Date(NOW.getTime() - 1) })
    expect(await enroll(deps(), await request(), { clientAddress: "x" })).toMatchObject({
      ok: false,
      reason: "expired",
    })
  })

  test("a reused nonce is refused", async () => {
    const first = await request()
    await enroll(deps(), first, { clientAddress: "x" })
    const replay = await request({ nonce: first.nonce })
    expect(await enroll(deps(), replay, { clientAddress: "x" })).toMatchObject({ ok: false, reason: "replayed_nonce" })
  })

  test("a host that is no longer active refuses the replica", async () => {
    state.activateResult = { ok: false, reason: "revoked" }
    expect(await enroll(deps(), await request(), { clientAddress: "x" })).toMatchObject({
      ok: false,
      reason: "revoked",
    })
  })
})
