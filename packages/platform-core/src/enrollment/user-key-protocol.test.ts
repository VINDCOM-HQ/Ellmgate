import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { EnrollmentProtocol } from "./protocol"
import { MachineAttestationKey } from "./mak"
import { UserKeyProtocol } from "./user-key-protocol"
import { UserKeyDocuments } from "./user-key-documents"

const FIXTURES = path.join(import.meta.dir, "../../test/fixtures/enrollment")
const PKCS8_PREFIX = "302e020100300506032b657004220420"

const FixtureFile = z.strictObject({
  valid: z.array(z.strictObject({ name: z.string(), value: z.unknown(), expected: z.unknown().optional() })),
  invalid: z.array(z.strictObject({ name: z.string(), value: z.unknown() })),
})

const Signed = z.object({ message: z.string(), signature: z.string() })
const Mac = z.object({ message: z.string(), proof: z.string() })
const Jwk = z.strictObject({ kty: z.literal("EC"), crv: z.literal("P-256"), x: z.string(), y: z.string() })

const Vectors = z.object({
  fixed: z.object({
    consoleUrl: z.string(),
    deploymentId: z.string(),
    enrollmentId: z.string(),
    userKeyId: z.string(),
    ts: z.number(),
    enrollNonce: z.string(),
    proofNonce: z.string(),
    registerNonce: z.string(),
  }),
  configSigningKey: z.object({ kid: z.string() }),
  deviceKey: z.object({ seedHex: z.string(), publicKey: z.string(), thumbprint: z.string() }),
  userKey: z.object({ seedHex: z.string(), publicKey: z.string(), thumbprint: z.string() }),
  otherUserKey: z.object({ publicKey: z.string() }),
  mak: z.object({ dHex: z.string(), pub: Jwk, thumbprint: z.string() }),
  otherMak: z.object({ pub: Jwk }),
  bearer: z.object({ value: z.string(), ath: z.string(), otherValue: z.string(), otherAth: z.string() }),
  osAccount: z.object({
    salt: z.string(),
    enrollmentId: z.string(),
    osPrincipal: z.string(),
    input: z.string(),
    value: z.string(),
  }),
  enrollV2: z.object({
    enrollmentKeyHex: z.string(),
    clientProofWithMak: Mac,
    clientProofWithoutMak: Mac,
    possession: Signed,
    serverProofWithMak: Mac,
    serverProofWithoutMak: Mac,
    request: z.unknown(),
  }),
  machineAttestation: z.object({
    deviceProof: Signed,
    possession: Signed,
    authorisation: Signed,
    request: z.unknown(),
  }),
  registration: z.object({ proof: Signed, makCosign: Signed, request: z.unknown() }),
})

const vectors = Vectors.parse(await Bun.file(path.join(FIXTURES, "user-key-vectors.json")).json())
const fixed = vectors.fixed
const enrollmentKey = Uint8Array.from(Buffer.from(vectors.enrollV2.enrollmentKeyHex, "hex"))

async function load(name: string) {
  return FixtureFile.parse(await Bun.file(path.join(FIXTURES, name)).json())
}

async function importEd25519(seedHex: string) {
  return crypto.subtle.importKey("pkcs8", Buffer.from(PKCS8_PREFIX + seedHex, "hex"), { name: "Ed25519" }, false, [
    "sign",
  ])
}

async function importMak(dHex: string) {
  const d = Buffer.from(dHex, "hex").toString("base64url")
  return crypto.subtle.importKey("jwk", { ...vectors.mak.pub, d }, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ])
}

const schemaSuites: ReadonlyArray<{ readonly file: string; readonly schema: z.ZodType }> = [
  { file: "user-key-enroll-request-v2.json", schema: UserKeyProtocol.EnrollRequestV2 },
  { file: "user-key-enroll-response-v2.json", schema: UserKeyProtocol.EnrollResponseV2 },
  { file: "user-key-machine-attestation-request.json", schema: UserKeyProtocol.MachineAttestationRequest },
  { file: "user-key-machine-attestation-response.json", schema: UserKeyProtocol.MachineAttestationResponse },
  { file: "user-key-registration-request.json", schema: UserKeyProtocol.RegisterRequest },
  { file: "user-key-registration-response.json", schema: UserKeyProtocol.RegisterResponse },
  { file: "user-key-proof.json", schema: UserKeyProtocol.UserKeyProof },
  { file: "user-key-relinquish-request.json", schema: UserKeyProtocol.RelinquishRequest },
  { file: "user-key-relinquish-response.json", schema: UserKeyProtocol.RelinquishResponse },
  { file: "user-key-machine-document.json", schema: UserKeyProtocol.MachineUserKeysDocument },
  { file: "user-key-machine-attestation-document.json", schema: UserKeyProtocol.MachineAttestationDocument },
  { file: "user-key-revocation-notice-v2.json", schema: UserKeyDocuments.RevocationNoticeV2 },
  { file: "user-key-revocation-feed-v2.json", schema: UserKeyDocuments.RevocationFeedV2 },
  { file: "revocation-feed-v2-credential-versions.json", schema: UserKeyDocuments.RevocationFeedV2 },
  { file: "user-key-device-cert.json", schema: UserKeyDocuments.DeviceCert },
]

for (const suite of schemaSuites) {
  const fixtures = await load(suite.file)
  describe(suite.file, () => {
    test("has valid and invalid cases", () => {
      expect(fixtures.valid.length).toBeGreaterThan(0)
      expect(fixtures.invalid.length).toBeGreaterThan(0)
    })
    for (const entry of fixtures.valid) {
      test(`accepts ${entry.name}`, () => {
        const parsed = suite.schema.safeParse(entry.value)
        expect(parsed.success).toBe(true)
        expect(parsed.data).toEqual(entry.expected ?? entry.value)
      })
    }
    for (const entry of fixtures.invalid) {
      test(`rejects ${entry.name}`, () => {
        expect(suite.schema.safeParse(entry.value).success).toBe(false)
      })
    }
  })
}

describe("registration notice key id", () => {
  test("is the version 8 UUID derived from the presented key thumbprint", async () => {
    const raw = await Bun.file(path.join(FIXTURES, "user-key-vectors.json")).json()
    const registration = z
      .object({ thumbprint: z.string(), userKeyId: z.string() })
      .parse(raw.revocationV2.registration)
    expect(await UserKeyProtocol.registrationNoticeKeyId(registration.thumbprint)).toBe(registration.userKeyId)
    expect(registration.userKeyId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(await UserKeyProtocol.registrationNoticeKeyId(vectors.mak.thumbprint)).not.toBe(registration.userKeyId)
  })
})

describe("encodings", () => {
  test("ath is the SHA-256 of the ASCII bearer", async () => {
    expect(await UserKeyProtocol.ath(vectors.bearer.value)).toBe(vectors.bearer.ath)
    expect(await UserKeyProtocol.ath(vectors.bearer.otherValue)).toBe(vectors.bearer.otherAth)
  })

  test("ath refuses an empty or non-ASCII bearer", async () => {
    await expect(UserKeyProtocol.ath("")).rejects.toThrow()
    await expect(UserKeyProtocol.ath("bearer with space")).rejects.toThrow()
    await expect(UserKeyProtocol.ath("bearér")).rejects.toThrow()
  })

  test("the OS account value is an HMAC keyed by the machine salt", async () => {
    const { salt, enrollmentId, osPrincipal } = vectors.osAccount
    expect(UserKeyProtocol.osAccountInput(enrollmentId, osPrincipal)).toBe(vectors.osAccount.input)
    expect(await UserKeyProtocol.osAccount(salt, enrollmentId, osPrincipal)).toBe(vectors.osAccount.value)
    expect(UserKeyProtocol.OsAccount.safeParse(vectors.osAccount.value).success).toBe(true)
  })

  test("the OS account value cannot be recomputed without the salt", async () => {
    const { salt, enrollmentId, osPrincipal } = vectors.osAccount
    const otherSalt = Buffer.alloc(32, 7).toString("base64url")
    expect(await UserKeyProtocol.osAccount(otherSalt, enrollmentId, osPrincipal)).not.toBe(vectors.osAccount.value)
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(vectors.osAccount.input)),
    )
    expect(Buffer.from(digest).toString("base64url")).not.toBe(vectors.osAccount.value)
    await expect(UserKeyProtocol.osAccount("short", enrollmentId, osPrincipal)).rejects.toThrow()
    await expect(UserKeyProtocol.osAccount(salt, enrollmentId, "")).rejects.toThrow()
  })

  test("the user key thumbprint is the RFC 7638 OKP thumbprint", async () => {
    expect(await UserKeyProtocol.userKeyThumbprint(vectors.userKey.publicKey)).toBe(vectors.userKey.thumbprint)
  })
})

describe("enrol request v2", () => {
  const withMak = {
    consoleUrl: fixed.consoleUrl,
    nonce: fixed.enrollNonce,
    deviceKeyPub: vectors.deviceKey.publicKey,
    makThumbprint: vectors.mak.thumbprint,
    makProtection: "tpm" as const,
  }
  const withoutMak = { ...withMak, makThumbprint: null, makProtection: null }

  test("the client proof covers the MAK thumbprint and protection", async () => {
    expect(UserKeyProtocol.clientProofV2Message(withMak)).toBe(vectors.enrollV2.clientProofWithMak.message)
    expect(await UserKeyProtocol.computeClientProofV2(enrollmentKey, withMak)).toBe(
      vectors.enrollV2.clientProofWithMak.proof,
    )
    expect(
      await UserKeyProtocol.verifyClientProofV2(enrollmentKey, withMak, vectors.enrollV2.clientProofWithMak.proof),
    ).toBe(true)
  })

  test("without a MAK the last two fields are empty", async () => {
    expect(UserKeyProtocol.clientProofV2Message(withoutMak)).toBe(vectors.enrollV2.clientProofWithoutMak.message)
    expect(await UserKeyProtocol.computeClientProofV2(enrollmentKey, withoutMak)).toBe(
      vectors.enrollV2.clientProofWithoutMak.proof,
    )
  })

  test("a relaying host cannot swap in its own MAK or downgrade the protection", async () => {
    const proof = vectors.enrollV2.clientProofWithMak.proof
    const swapped = { ...withMak, makThumbprint: vectors.userKey.thumbprint }
    expect(await UserKeyProtocol.verifyClientProofV2(enrollmentKey, swapped, proof)).toBe(false)
    expect(
      await UserKeyProtocol.verifyClientProofV2(enrollmentKey, { ...withMak, makProtection: "software" }, proof),
    ).toBe(false)
    expect(await UserKeyProtocol.verifyClientProofV2(enrollmentKey, withoutMak, proof)).toBe(false)
  })

  test("the v1 client proof never verifies as v2", async () => {
    const v1 = await EnrollmentProtocol.computeClientProof(enrollmentKey, withMak)
    expect(await UserKeyProtocol.verifyClientProofV2(enrollmentKey, withoutMak, v1)).toBe(false)
  })

  test("the MAK possession signature verifies over the possession message", async () => {
    expect(UserKeyProtocol.makPossessionMessage(withMak)).toBe(vectors.enrollV2.possession.message)
    const request = UserKeyProtocol.EnrollRequestV2.parse(vectors.enrollV2.request)
    expect(request.mak).toBeDefined()
    expect(await UserKeyProtocol.verifyMakPossession(request)).toBe(true)
    const relayed = { ...request, consoleUrl: "https://console.example.com.phish.test" }
    expect(await UserKeyProtocol.verifyMakPossession(relayed)).toBe(false)
    expect(await UserKeyProtocol.verifyMakPossession({ ...request, mak: undefined })).toBe(false)
  })

  test("the server proof v2 names the MAK the console accepted", async () => {
    const input = {
      enrollmentId: fixed.enrollmentId,
      deploymentId: fixed.deploymentId,
      kid: vectors.configSigningKey.kid,
      nonce: fixed.enrollNonce,
      consoleUrl: fixed.consoleUrl,
      makThumbprint: vectors.mak.thumbprint,
    }
    expect(UserKeyProtocol.serverProofV2Message(input)).toBe(vectors.enrollV2.serverProofWithMak.message)
    expect(await UserKeyProtocol.computeServerProofV2(enrollmentKey, input)).toBe(
      vectors.enrollV2.serverProofWithMak.proof,
    )
    const none = { ...input, makThumbprint: null }
    expect(UserKeyProtocol.serverProofV2Message(none)).toBe(vectors.enrollV2.serverProofWithoutMak.message)
    expect(
      await UserKeyProtocol.verifyServerProofV2(enrollmentKey, none, vectors.enrollV2.serverProofWithMak.proof),
    ).toBe(false)
  })

  test("either request version parses through the combined schema", () => {
    expect(UserKeyProtocol.AnyEnrollRequest.parse(vectors.enrollV2.request).v).toBe(2)
  })
})

describe("machine attestation request", () => {
  test("the attest purpose is a machine device proof purpose", () => {
    expect(EnrollmentProtocol.DeviceProofPurpose.options).toContain("attest")
    expect(
      EnrollmentProtocol.deviceProofMessage("attest", {
        enrollmentId: fixed.enrollmentId,
        ts: fixed.ts,
        nonce: fixed.proofNonce,
      }),
    ).toBe(vectors.machineAttestation.deviceProof.message)
  })

  test("the possession signature binds the MAK to the proof nonce and device key", async () => {
    const request = UserKeyProtocol.MachineAttestationRequest.parse(vectors.machineAttestation.request)
    const input = {
      consoleUrl: fixed.consoleUrl,
      enrollmentId: fixed.enrollmentId,
      proofNonce: fixed.proofNonce,
      deviceKeyThumbprint: vectors.deviceKey.thumbprint,
      makThumbprint: vectors.mak.thumbprint,
    }
    expect(UserKeyProtocol.makAttestMessage(input)).toBe(vectors.machineAttestation.possession.message)
    expect(await UserKeyProtocol.verifyMakAttest(request, input)).toBe(true)
    expect(await UserKeyProtocol.verifyMakAttest(request, { ...input, proofNonce: fixed.registerNonce })).toBe(false)
    expect(
      await UserKeyProtocol.verifyMakAttest(request, { ...input, deviceKeyThumbprint: vectors.userKey.thumbprint }),
    ).toBe(false)
  })

  test("a possession for another MAK is refused even with a matching thumbprint input", async () => {
    const request = UserKeyProtocol.MachineAttestationRequest.parse(vectors.machineAttestation.request)
    const other = {
      ...request,
      mak: { ...request.mak, pub: MachineAttestationKey.PublicKey.parse(vectors.otherMak.pub) },
    }
    const input = {
      consoleUrl: fixed.consoleUrl,
      enrollmentId: fixed.enrollmentId,
      proofNonce: fixed.proofNonce,
      deviceKeyThumbprint: vectors.deviceKey.thumbprint,
      makThumbprint: vectors.mak.thumbprint,
    }
    expect(await UserKeyProtocol.verifyMakAttest(other, input)).toBe(false)
  })
})

describe("user-key registration", () => {
  const request = UserKeyProtocol.RegisterRequest.parse(vectors.registration.request)

  test("the proof message and Ed25519 proof match the vector byte for byte", async () => {
    expect(UserKeyProtocol.registerProofMessage(request, vectors.bearer.ath)).toBe(vectors.registration.proof.message)
    const privateKey = await importEd25519(vectors.userKey.seedHex)
    const unsigned = { ...request, proof: undefined, makCosign: undefined }
    expect(await UserKeyProtocol.signRegisterProof(privateKey, unsigned, vectors.bearer.ath)).toBe(request.proof)
    expect(await UserKeyProtocol.verifyRegisterProof(request, vectors.bearer.ath)).toBe(true)
  })

  test("a captured registration is useless with another bearer", async () => {
    expect(await UserKeyProtocol.verifyRegisterProof(request, vectors.bearer.otherAth)).toBe(false)
  })

  test("the proof must be made by the key being registered", async () => {
    const swapped = { ...request, userKeyPub: vectors.otherUserKey.publicKey }
    expect(await UserKeyProtocol.verifyRegisterProof(swapped, vectors.bearer.ath)).toBe(false)
  })

  test("the MAK co-signature binds the key thumbprint, OS account, nonce and bearer", async () => {
    const mak = MachineAttestationKey.PublicKey.parse(vectors.mak.pub)
    const thumbprint = vectors.userKey.thumbprint
    expect(UserKeyProtocol.makCosignMessage(request, thumbprint, vectors.bearer.ath)).toBe(
      vectors.registration.makCosign.message,
    )
    expect(await UserKeyProtocol.verifyMakCosign(mak, request, vectors.bearer.ath)).toBe(true)
    expect(await UserKeyProtocol.verifyMakCosign(mak, request, vectors.bearer.otherAth)).toBe(false)
    expect(
      await UserKeyProtocol.verifyMakCosign(mak, { ...request, nonce: fixed.proofNonce }, vectors.bearer.ath),
    ).toBe(false)
    expect(
      await UserKeyProtocol.verifyMakCosign(
        mak,
        { ...request, userKeyPub: vectors.otherUserKey.publicKey },
        vectors.bearer.ath,
      ),
    ).toBe(false)
    const otherMak = MachineAttestationKey.PublicKey.parse(vectors.otherMak.pub)
    expect(await UserKeyProtocol.verifyMakCosign(otherMak, request, vectors.bearer.ath)).toBe(false)
  })

  test("an asserted registration has no co-signature to verify", async () => {
    const mak = MachineAttestationKey.PublicKey.parse(vectors.mak.pub)
    expect(await UserKeyProtocol.verifyMakCosign(mak, { ...request, makCosign: undefined }, vectors.bearer.ath)).toBe(
      false,
    )
  })

  test("a fresh co-signature round-trips", async () => {
    const privateKey = await importMak(vectors.mak.dHex)
    const mak = MachineAttestationKey.PublicKey.parse(vectors.mak.pub)
    const makCosign = await UserKeyProtocol.signMakCosign(privateKey, request, vectors.bearer.ath)
    expect(MachineAttestationKey.Signature.safeParse(makCosign).success).toBe(true)
    expect(await UserKeyProtocol.verifyMakCosign(mak, { ...request, makCosign }, vectors.bearer.ath)).toBe(true)
  })
})

describe("relinquish body", () => {
  test("an empty body is an empty request", () => {
    expect(UserKeyProtocol.parseRelinquishBody("")).toEqual({})
    expect(UserKeyProtocol.parseRelinquishBody("{}")).toEqual({})
    expect(UserKeyProtocol.parseRelinquishBody('{"reason":"idp_refused"}')).toEqual({ reason: "idp_refused" })
  })

  test("anything else is refused", () => {
    for (const raw of [" ", "null", "[]", '{"reason":"admin"}', "{", '{"reason":"idp_refused","x":1}']) {
      expect(UserKeyProtocol.parseRelinquishBody(raw)).toBeNull()
    }
    expect(UserKeyProtocol.parseRelinquishBody("{}".padEnd(UserKeyProtocol.MAX_RELINQUISH_BYTES + 1, " "))).toBeNull()
  })
})

describe("constants", () => {
  test("domains and labels are those of the design", () => {
    expect(UserKeyProtocol.USER_KEY_PROOF_DOMAIN).toBe("ellmgate-user-key-proof-v1")
    expect(UserKeyProtocol.USER_KEY_REGISTER_DOMAIN).toBe("ellmgate-user-key-register-v1")
    expect(UserKeyProtocol.MAK_POSSESSION_DOMAIN).toBe("ellmgate-mak-possession-v1")
    expect(UserKeyProtocol.MAK_COSIGN_DOMAIN).toBe("ellmgate-mak-cosign-v1")
    expect(UserKeyProtocol.MAK_HEARTBEAT_DOMAIN).toBe("ellmgate-mak-heartbeat-v1")
    expect(UserKeyProtocol.MAK_ATTEST_DOMAIN).toBe("ellmgate-mak-attest-v1")
    expect(UserKeyProtocol.OS_ACCOUNT_DOMAIN).toBe("ellmgate-os-account-v1")
    expect(UserKeyProtocol.DEVICE_ASSERTION_DOMAIN).toBe("ellmgate-device-assertion-v1")
    expect(UserKeyProtocol.CLIENT_PROOF_LABEL_V2).toBe("c2")
    expect(UserKeyProtocol.SERVER_PROOF_LABEL_V2).toBe("s2")
    expect(UserKeyProtocol.DEVICE_CERT_TTL_SECONDS).toBe(3600)
    expect(UserKeyProtocol.USER_KEY_CAP_DEFAULT).toBe(25)
    expect(UserKeyProtocol.USER_KEY_DORMANT_DAYS_DEFAULT).toBe(90)
    expect(UserKeyProtocol.ATTESTATION_MAX_AGE_HOURS_DEFAULT).toBe(24)
  })
})

const Ed25519Cases = z.strictObject({
  cases: z.array(z.strictObject({ name: z.string(), key: z.string(), valid: z.boolean() })),
})
const ed25519Cases = Ed25519Cases.parse(await Bun.file(path.join(FIXTURES, "user-key-ed25519-keys.json")).json())

describe("user-key-ed25519-keys.json", () => {
  for (const entry of ed25519Cases.cases) {
    test(`${entry.valid ? "accepts" : "rejects"} ${entry.name}`, () => {
      expect(UserKeyProtocol.Ed25519PublicKey.safeParse(entry.key).success).toBe(entry.valid)
    })
  }
})

const AuthorisationFile = z.strictObject({
  context: z.strictObject({
    consoleUrl: z.string(),
    enrollmentId: z.string(),
    proofNonce: z.string(),
    deviceKeyPub: z.string(),
    deviceKeyThumbprint: z.string(),
  }),
  cases: z.array(
    z.strictObject({ name: z.string(), request: z.unknown(), possession: z.boolean(), authorised: z.boolean() }),
  ),
})
const authorisation = AuthorisationFile.parse(
  await Bun.file(path.join(FIXTURES, "user-key-machine-attestation-authorisation.json")).json(),
)

describe("user-key-machine-attestation-authorisation.json", () => {
  const context = authorisation.context
  test("the authorisation message and Ed25519 signature match the vector", async () => {
    const request = UserKeyProtocol.MachineAttestationRequest.parse(vectors.machineAttestation.request)
    const input = {
      consoleUrl: context.consoleUrl,
      enrollmentId: context.enrollmentId,
      proofNonce: context.proofNonce,
      makThumbprint: vectors.mak.thumbprint,
      protection: request.mak.protection,
      replace: false,
    }
    expect(UserKeyProtocol.makAttestAuthorisationMessage(input)).toBe(vectors.machineAttestation.authorisation.message)
    const privateKey = await importEd25519(vectors.deviceKey.seedHex)
    expect(await UserKeyProtocol.signMakAttestAuthorisation(privateKey, input)).toBe(
      vectors.machineAttestation.authorisation.signature,
    )
  })

  for (const entry of authorisation.cases) {
    test(`${entry.authorised ? "authorises" : "refuses"} ${entry.name}`, async () => {
      const request = UserKeyProtocol.MachineAttestationRequest.parse(entry.request)
      const makThumbprint = await MachineAttestationKey.thumbprint(request.mak.pub)
      const possession = await UserKeyProtocol.verifyMakAttest(request, {
        consoleUrl: context.consoleUrl,
        enrollmentId: context.enrollmentId,
        proofNonce: context.proofNonce,
        deviceKeyThumbprint: context.deviceKeyThumbprint,
        makThumbprint,
      })
      expect(possession).toBe(entry.possession)
      const authorised = await UserKeyProtocol.verifyMakAttestAuthorisation(context.deviceKeyPub, request, context)
      expect(authorised).toBe(entry.authorised)
    })
  }
})

const AthFile = z.strictObject({
  cases: z.array(
    z.strictObject({
      name: z.string(),
      kind: z.enum(["proof", "heartbeat", "assertion", "register"]),
      purpose: EnrollmentProtocol.DeviceProofPurpose.optional(),
      ath: z.string(),
      signature: z.string(),
      valid: z.boolean(),
    }),
  ),
})
const athCases = AthFile.parse(await Bun.file(path.join(FIXTURES, "user-key-ath-binding.json")).json())

describe("registration bearer binding", () => {
  const request = UserKeyProtocol.RegisterRequest.parse(vectors.registration.request)
  for (const entry of athCases.cases.filter((candidate) => candidate.kind === "register")) {
    test(`${entry.valid ? "accepts" : "refuses"} ${entry.name}`, async () => {
      expect(await UserKeyProtocol.verifyRegisterProof({ ...request, proof: entry.signature }, entry.ath)).toBe(
        entry.valid,
      )
    })
  }

  test("signing a registration or co-signature without a bearer hash is refused", async () => {
    const privateKey = await importEd25519(vectors.userKey.seedHex)
    await expect(UserKeyProtocol.signRegisterProof(privateKey, request, "")).rejects.toThrow()
    const mak = await importMak(vectors.mak.dHex)
    await expect(UserKeyProtocol.signMakCosign(mak, request, "")).rejects.toThrow()
    const pub = MachineAttestationKey.PublicKey.parse(vectors.mak.pub)
    expect(await UserKeyProtocol.verifyMakCosign(pub, request, "")).toBe(false)
  })
})

const RequirementFile = z.strictObject({
  cases: z.array(
    z.strictObject({
      name: z.string(),
      request: z.unknown(),
      requirement: UserKeyProtocol.MakRequirement,
      satisfied: z.boolean(),
    }),
  ),
})
const requirements = RequirementFile.parse(await Bun.file(path.join(FIXTURES, "user-key-mak-requirement.json")).json())

describe("user-key-mak-requirement.json", () => {
  for (const entry of requirements.cases) {
    test(`${entry.satisfied ? "satisfies" : "fails"} ${entry.name}`, () => {
      const request = UserKeyProtocol.AnyEnrollRequest.parse(entry.request)
      expect(UserKeyProtocol.satisfiesMakRequirement(request, entry.requirement)).toBe(entry.satisfied)
    })
  }

  test("the refusal reason is mak_required", () => {
    expect(UserKeyProtocol.MAK_REQUIRED).toBe("mak_required")
  })
})
