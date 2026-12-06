import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { EnrollmentProtocol } from "./protocol"
import { MachineAttestationKey } from "./mak"
import { UserKeyHeaders } from "./user-key-headers"

const FIXTURES = path.join(import.meta.dir, "../../test/fixtures/enrollment")
const PKCS8_PREFIX = "302e020100300506032b657004220420"

const Signed = z.object({ message: z.string(), signature: z.string() })

const Vectors = z.object({
  fixed: z.object({ enrollmentId: z.string(), userKeyId: z.string(), ts: z.number(), proofNonce: z.string() }),
  userKey: z.object({ seedHex: z.string(), publicKey: z.string() }),
  otherUserKey: z.object({ publicKey: z.string() }),
  mak: z.object({ dHex: z.string(), pub: z.unknown() }),
  otherMak: z.object({ pub: z.unknown() }),
  bearer: z.object({ ath: z.string(), otherAth: z.string() }),
  userKeyProof: z.object({
    proofs: z.record(z.string(), z.object({ ath: z.string(), message: z.string(), signature: z.string() })),
    machineAttestation: Signed,
    headers: z.record(z.string(), z.string()),
  }),
})

const HeaderFile = z.strictObject({
  cases: z.array(
    z.strictObject({
      name: z.string(),
      purpose: EnrollmentProtocol.DeviceProofPurpose,
      headers: z.record(z.string(), z.string()),
      expected: z.enum(["absent", "malformed", "device", "user-key"]),
    }),
  ),
  pairings: z.array(
    z.strictObject({
      kind: z.enum(["device", "user-key"]),
      purpose: EnrollmentProtocol.DeviceProofPurpose,
      accepted: z.boolean(),
    }),
  ),
})

const vectors = Vectors.parse(await Bun.file(path.join(FIXTURES, "user-key-vectors.json")).json())
const headerFile = HeaderFile.parse(await Bun.file(path.join(FIXTURES, "user-key-proof-headers.json")).json())
const mak = MachineAttestationKey.PublicKey.parse(vectors.mak.pub)
const fixed = vectors.fixed

const unsigned = { enrollmentId: fixed.enrollmentId, userKeyId: fixed.userKeyId, ts: fixed.ts, nonce: fixed.proofNonce }

function proofFor(purpose: string) {
  const entry = vectors.userKeyProof.proofs[purpose]
  if (!entry) throw new Error(`missing vector for ${purpose}`)
  return entry
}

describe("user-key-proof-headers.json", () => {
  for (const entry of headerFile.cases) {
    test(`${entry.name} is ${entry.expected}`, () => {
      expect(UserKeyHeaders.readProofHeaders(new Headers(entry.headers), entry.purpose).kind).toBe(entry.expected)
    })
  }

  for (const entry of headerFile.pairings) {
    test(`${entry.kind} proofs ${entry.accepted ? "accept" : "refuse"} ${entry.purpose}`, () => {
      expect(UserKeyHeaders.acceptsPurpose(entry.kind, entry.purpose)).toBe(entry.accepted)
    })
  }

  test("a user-key set carries the parsed proof and the attestation", () => {
    const result = UserKeyHeaders.readProofHeaders(new Headers(vectors.userKeyProof.headers), "heartbeat")
    expect(result).toEqual({
      kind: "user-key",
      proof: { ...unsigned, signature: proofFor("heartbeat").signature },
      machineAttestation: vectors.userKeyProof.machineAttestation.signature,
    })
  })

  test("a device set parses exactly like the existing reader", () => {
    const headers = new Headers(vectors.userKeyProof.headers)
    headers.delete(UserKeyHeaders.HEADERS.userKeyId)
    headers.delete(UserKeyHeaders.HEADERS.machineAttestation)
    const legacy = EnrollmentProtocol.readDeviceProofHeaders(headers)
    const result = UserKeyHeaders.readProofHeaders(headers, "config")
    expect(legacy.kind).toBe("present")
    expect(result.kind).toBe("device")
    if (legacy.kind === "present" && result.kind === "device") expect(result.proof).toEqual(legacy.proof)
  })
})

describe("user-key proofs", () => {
  test("messages and signatures match the vectors for every purpose", async () => {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8",
      Buffer.from(PKCS8_PREFIX + vectors.userKey.seedHex, "hex"),
      { name: "Ed25519" },
      false,
      ["sign"],
    )
    for (const purpose of UserKeyHeaders.USER_KEY_PURPOSES) {
      const vector = proofFor(purpose)
      expect(UserKeyHeaders.userKeyProofMessage(purpose, unsigned, vector.ath)).toBe(vector.message)
      const signed = await UserKeyHeaders.signUserKeyProof(privateKey, purpose, unsigned, vector.ath)
      expect(signed.signature).toBe(vector.signature)
      expect(await UserKeyHeaders.verifyUserKeyProof(vectors.userKey.publicKey, purpose, signed, vector.ath)).toBe(true)
    }
  })

  test("relinquish uses an empty ath", () => {
    expect(proofFor("relinquish").ath).toBe("")
  })

  test("a proof does not verify for another purpose, bearer or key", async () => {
    const signed = { ...unsigned, signature: proofFor("heartbeat").signature }
    const pub = vectors.userKey.publicKey
    expect(await UserKeyHeaders.verifyUserKeyProof(pub, "config", signed, vectors.bearer.ath)).toBe(false)
    expect(await UserKeyHeaders.verifyUserKeyProof(pub, "heartbeat", signed, vectors.bearer.otherAth)).toBe(false)
    expect(
      await UserKeyHeaders.verifyUserKeyProof(vectors.otherUserKey.publicKey, "heartbeat", signed, vectors.bearer.ath),
    ).toBe(false)
    expect(
      await UserKeyHeaders.verifyUserKeyProof(
        pub,
        "heartbeat",
        { ...signed, userKeyId: fixed.enrollmentId },
        vectors.bearer.ath,
      ),
    ).toBe(false)
  })

  test("a user-key proof never verifies as a device proof", async () => {
    const signed = {
      enrollmentId: fixed.enrollmentId,
      ts: fixed.ts,
      nonce: fixed.proofNonce,
      signature: proofFor("heartbeat").signature,
    }
    expect(await EnrollmentProtocol.verifyDeviceProof(vectors.userKey.publicKey, "heartbeat", signed)).toBe(false)
  })

  test("header names and builder round-trip", () => {
    const signed = { ...unsigned, signature: proofFor("heartbeat").signature }
    const headers = UserKeyHeaders.userKeyProofHeaders(signed, vectors.userKeyProof.machineAttestation.signature)
    expect(headers).toEqual(vectors.userKeyProof.headers)
    const parsed = UserKeyHeaders.readProofHeaders(new Headers(headers), "heartbeat")
    expect(parsed.kind).toBe("user-key")
    expect(UserKeyHeaders.userKeyProofHeaders(signed, null)).not.toHaveProperty(
      UserKeyHeaders.HEADERS.machineAttestation,
    )
  })
})

describe("machine attestation heartbeat header", () => {
  test("the message and signature match the vector", async () => {
    const signature = vectors.userKeyProof.machineAttestation.signature
    expect(UserKeyHeaders.makHeartbeatMessage(unsigned, vectors.bearer.ath)).toBe(
      vectors.userKeyProof.machineAttestation.message,
    )
    expect(await UserKeyHeaders.verifyMakHeartbeat(mak, unsigned, vectors.bearer.ath, signature)).toBe(true)
  })

  test("it is bound to the bearer, nonce, user key and MAK", async () => {
    const signature = vectors.userKeyProof.machineAttestation.signature
    const otherMak = MachineAttestationKey.PublicKey.parse(vectors.otherMak.pub)
    expect(await UserKeyHeaders.verifyMakHeartbeat(mak, unsigned, vectors.bearer.otherAth, signature)).toBe(false)
    expect(
      await UserKeyHeaders.verifyMakHeartbeat(
        mak,
        { ...unsigned, nonce: "AAECAwQFBgcICQoLDA0ODw" },
        vectors.bearer.ath,
        signature,
      ),
    ).toBe(false)
    expect(
      await UserKeyHeaders.verifyMakHeartbeat(
        mak,
        { ...unsigned, userKeyId: fixed.enrollmentId },
        vectors.bearer.ath,
        signature,
      ),
    ).toBe(false)
    expect(await UserKeyHeaders.verifyMakHeartbeat(otherMak, unsigned, vectors.bearer.ath, signature)).toBe(false)
  })

  test("a fresh heartbeat attestation round-trips", async () => {
    const d = Buffer.from(vectors.mak.dHex, "hex").toString("base64url")
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      { ...mak, d },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    )
    const signature = await UserKeyHeaders.signMakHeartbeat(privateKey, unsigned, vectors.bearer.ath)
    expect(await UserKeyHeaders.verifyMakHeartbeat(mak, unsigned, vectors.bearer.ath, signature)).toBe(true)
  })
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

describe("user-key-ath-binding.json (proofs and heartbeat attestations)", () => {
  for (const entry of athCases.cases.filter((candidate) => candidate.kind === "proof")) {
    test(`${entry.valid ? "accepts" : "refuses"} ${entry.name}`, async () => {
      const purpose = entry.purpose
      if (purpose === undefined) throw new Error("proof case without a purpose")
      const proof = { ...unsigned, signature: entry.signature }
      expect(await UserKeyHeaders.verifyUserKeyProof(vectors.userKey.publicKey, purpose, proof, entry.ath)).toBe(
        entry.valid,
      )
    })
  }

  for (const entry of athCases.cases.filter((candidate) => candidate.kind === "heartbeat")) {
    test(`${entry.valid ? "accepts" : "refuses"} ${entry.name}`, async () => {
      expect(await UserKeyHeaders.verifyMakHeartbeat(mak, unsigned, entry.ath, entry.signature)).toBe(entry.valid)
    })
  }

  test("signing refuses a bearer hash that does not match the purpose", async () => {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8",
      Buffer.from(PKCS8_PREFIX + vectors.userKey.seedHex, "hex"),
      { name: "Ed25519" },
      false,
      ["sign"],
    )
    await expect(UserKeyHeaders.signUserKeyProof(privateKey, "heartbeat", unsigned, "")).rejects.toThrow()
    await expect(
      UserKeyHeaders.signUserKeyProof(privateKey, "relinquish", unsigned, vectors.bearer.ath),
    ).rejects.toThrow()
  })
})
