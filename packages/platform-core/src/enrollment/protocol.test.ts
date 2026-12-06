import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "./protocol"

const FIXTURES = path.join(import.meta.dir, "../../test/fixtures/enrollment")
const PKCS8_PREFIX = "302e020100300506032b657004220420"

const FixtureFile = z.strictObject({
  valid: z.array(z.strictObject({ name: z.string(), value: z.unknown(), expected: z.unknown().optional() })),
  invalid: z.array(z.strictObject({ name: z.string(), value: z.unknown() })),
})

async function load(name: string) {
  return FixtureFile.parse(await Bun.file(path.join(FIXTURES, name)).json())
}

const Vectors = z.object({
  token: z.object({ raw: z.string(), tokenId: z.string(), secret: z.string(), enrollmentKeyHex: z.string() }),
  deviceKey: z.object({ seedHex: z.string(), publicKey: z.string(), thumbprint: z.string() }),
  configSigningKey: z.object({ seedHex: z.string(), pkcs8: z.string(), kid: z.string(), publicKey: z.string() }),
  clientProof: z.object({
    consoleUrl: z.string(),
    nonce: z.string(),
    deviceKeyPub: z.string(),
    message: z.string(),
    proof: z.string(),
  }),
  serverProof: z.object({
    enrollmentId: z.string(),
    deploymentId: z.string(),
    kid: z.string(),
    nonce: z.string(),
    consoleUrl: z.string(),
    message: z.string(),
    proof: z.string(),
  }),
  deploymentFingerprint: z.object({ fingerprint: z.string() }),
  deviceProof: z.object({
    purpose: z.literal("heartbeat"),
    enrollmentId: z.string(),
    ts: z.number(),
    nonce: z.string(),
    message: z.string(),
    signature: z.string(),
  }),
  enrollmentRequest: z.unknown(),
  enrollmentResponse: z.object({ nowSeconds: z.number(), rawBody: z.string(), header: z.string() }),
  revocationResponse: z.object({ nowSeconds: z.number(), rawBody: z.string(), header: z.string() }),
})

const vectors = Vectors.parse(await Bun.file(path.join(FIXTURES, "protocol-vectors.json")).json())

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

async function importSeed(seedHex: string) {
  return crypto.subtle.importKey("pkcs8", hexToBytes(PKCS8_PREFIX + seedHex), { name: "Ed25519" }, false, ["sign"])
}

const schemaSuites: ReadonlyArray<{ readonly file: string; readonly schema: z.ZodType }> = [
  { file: "protocol-enroll-request.json", schema: EnrollmentProtocol.EnrollRequest },
  { file: "protocol-enroll-response.json", schema: EnrollmentProtocol.EnrollResponse },
  { file: "protocol-device-proof.json", schema: EnrollmentProtocol.DeviceProof },
  { file: "protocol-revocation.json", schema: EnrollmentProtocol.RevocationNotice },
]

for (const suite of schemaSuites) {
  const fixtures = await load(suite.file)
  describe(suite.file, () => {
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

const tokenFixtures = await load("protocol-tokens.json")

describe("protocol-tokens.json", () => {
  const fixtures = tokenFixtures
  for (const entry of fixtures.valid) {
    test(`parses ${entry.name}`, () => {
      expect(EnrollmentProtocol.parseToken(String(entry.value))).toEqual(entry.expected as never)
    })
  }
  for (const entry of fixtures.invalid) {
    test(`rejects ${entry.name}`, () => {
      expect(EnrollmentProtocol.parseToken(String(entry.value))).toBeNull()
    })
  }
})

describe("enrolment token", () => {
  test("formats the vector token from its parts", () => {
    expect(EnrollmentProtocol.formatToken(vectors.token.tokenId, vectors.token.secret)).toBe(vectors.token.raw)
  })

  test("generates a 256-bit secret that round-trips through the token format", () => {
    const secret = EnrollmentProtocol.generateSecret()
    const token = EnrollmentProtocol.formatToken(vectors.token.tokenId, secret)
    expect(EnrollmentProtocol.parseToken(token)).toEqual({ tokenId: vectors.token.tokenId, secret })
    expect(EnrollmentProtocol.generateSecret()).not.toBe(secret)
  })

  test("builds an enrolment link that carries the token only in the fragment", () => {
    const link = EnrollmentProtocol.enrollmentLink("https://console.example.com/ellmgate", vectors.token.raw)
    const url = new URL(link)
    expect(url.protocol).toBe("ellmgate:")
    expect(url.searchParams.get("console")).toBe("https://console.example.com/ellmgate")
    expect(url.hash).toBe(`#token=${vectors.token.raw}`)
    expect(url.search).not.toContain("egt_")
  })
})

describe("enrolment key and proofs", () => {
  test("derives K with HKDF-SHA256 exactly as the vector", async () => {
    expect(hex(await EnrollmentProtocol.deriveEnrollmentKey(vectors.token.secret))).toBe(vectors.token.enrollmentKeyHex)
  })

  test("refuses to derive K from a malformed secret", async () => {
    await expect(EnrollmentProtocol.deriveEnrollmentKey("short")).rejects.toThrow()
  })

  test("builds the client proof message and MAC as the vector", async () => {
    const key = await EnrollmentProtocol.deriveEnrollmentKey(vectors.token.secret)
    const input = {
      consoleUrl: vectors.clientProof.consoleUrl,
      nonce: vectors.clientProof.nonce,
      deviceKeyPub: vectors.clientProof.deviceKeyPub,
    }
    expect(EnrollmentProtocol.clientProofMessage(input)).toBe(vectors.clientProof.message)
    expect(await EnrollmentProtocol.computeClientProof(key, input)).toBe(vectors.clientProof.proof)
    expect(await EnrollmentProtocol.verifyClientProof(key, input, vectors.clientProof.proof)).toBe(true)
  })

  test("a client proof bound to another console is refused", async () => {
    const key = await EnrollmentProtocol.deriveEnrollmentKey(vectors.token.secret)
    const relayed = {
      consoleUrl: "https://console.example.com.phish.test",
      nonce: vectors.clientProof.nonce,
      deviceKeyPub: vectors.clientProof.deviceKeyPub,
    }
    expect(await EnrollmentProtocol.verifyClientProof(key, relayed, vectors.clientProof.proof)).toBe(false)
  })

  test("a malformed client proof is refused without throwing", async () => {
    const key = await EnrollmentProtocol.deriveEnrollmentKey(vectors.token.secret)
    const input = {
      consoleUrl: vectors.clientProof.consoleUrl,
      nonce: vectors.clientProof.nonce,
      deviceKeyPub: vectors.clientProof.deviceKeyPub,
    }
    expect(await EnrollmentProtocol.verifyClientProof(key, input, "!!")).toBe(false)
    expect(await EnrollmentProtocol.verifyClientProof(key, input, vectors.clientProof.proof.slice(0, 42))).toBe(false)
  })

  test("builds the server proof message and MAC as the vector", async () => {
    const key = await EnrollmentProtocol.deriveEnrollmentKey(vectors.token.secret)
    const input = {
      enrollmentId: vectors.serverProof.enrollmentId,
      deploymentId: vectors.serverProof.deploymentId,
      kid: vectors.serverProof.kid,
      nonce: vectors.serverProof.nonce,
      consoleUrl: vectors.serverProof.consoleUrl,
    }
    expect(EnrollmentProtocol.serverProofMessage(input)).toBe(vectors.serverProof.message)
    expect(await EnrollmentProtocol.computeServerProof(key, input)).toBe(vectors.serverProof.proof)
  })

  test("refuses a proof message field containing a line feed", () => {
    expect(() =>
      EnrollmentProtocol.clientProofMessage({
        consoleUrl: "https://a.example\nhttps://b.example",
        nonce: vectors.clientProof.nonce,
        deviceKeyPub: vectors.clientProof.deviceKeyPub,
      }),
    ).toThrow()
  })
})

describe("device key", () => {
  test("computes the RFC 7638 thumbprint of the vector key", async () => {
    expect(await EnrollmentProtocol.deviceKeyThumbprint(vectors.deviceKey.publicKey)).toBe(vectors.deviceKey.thumbprint)
  })

  test("builds and verifies the vector device proof", async () => {
    const proof = {
      enrollmentId: vectors.deviceProof.enrollmentId,
      ts: vectors.deviceProof.ts,
      nonce: vectors.deviceProof.nonce,
      signature: vectors.deviceProof.signature,
    }
    expect(EnrollmentProtocol.deviceProofMessage("heartbeat", proof)).toBe(vectors.deviceProof.message)
    expect(await EnrollmentProtocol.verifyDeviceProof(vectors.deviceKey.publicKey, "heartbeat", proof)).toBe(true)
  })

  test("a device proof for another purpose does not verify", async () => {
    const proof = {
      enrollmentId: vectors.deviceProof.enrollmentId,
      ts: vectors.deviceProof.ts,
      nonce: vectors.deviceProof.nonce,
      signature: vectors.deviceProof.signature,
    }
    expect(await EnrollmentProtocol.verifyDeviceProof(vectors.deviceKey.publicKey, "unenroll", proof)).toBe(false)
  })

  test("signs device proofs deterministically as the vector", async () => {
    const privateKey = await importSeed(vectors.deviceKey.seedHex)
    const proof = await EnrollmentProtocol.signDeviceProof(privateKey, "heartbeat", {
      enrollmentId: vectors.deviceProof.enrollmentId,
      ts: vectors.deviceProof.ts,
      nonce: vectors.deviceProof.nonce,
    })
    expect(proof.signature).toBe(vectors.deviceProof.signature)
  })

  test("a device proof with a malformed public key does not verify", async () => {
    const proof = {
      enrollmentId: vectors.deviceProof.enrollmentId,
      ts: vectors.deviceProof.ts,
      nonce: vectors.deviceProof.nonce,
      signature: vectors.deviceProof.signature,
    }
    expect(await EnrollmentProtocol.verifyDeviceProof("A".repeat(43), "heartbeat", proof)).toBe(false)
  })

  test("reads and writes device proof headers", () => {
    const proof = {
      enrollmentId: vectors.deviceProof.enrollmentId,
      ts: vectors.deviceProof.ts,
      nonce: vectors.deviceProof.nonce,
      signature: vectors.deviceProof.signature,
    }
    const headers = new Headers(EnrollmentProtocol.deviceProofHeaders(proof))
    expect(EnrollmentProtocol.readDeviceProofHeaders(headers)).toEqual({ kind: "present", proof })
    expect(EnrollmentProtocol.readDeviceProofHeaders(new Headers())).toEqual({ kind: "absent" })
    headers.delete(EnrollmentProtocol.HEADERS.signature)
    expect(EnrollmentProtocol.readDeviceProofHeaders(headers)).toEqual({ kind: "malformed" })
    const leadingZero = new Headers(EnrollmentProtocol.deviceProofHeaders(proof))
    leadingZero.set(EnrollmentProtocol.HEADERS.timestamp, `0${proof.ts}`)
    expect(EnrollmentProtocol.readDeviceProofHeaders(leadingZero)).toEqual({ kind: "malformed" })
  })
})

describe("deployment fingerprint", () => {
  test("is 128 bits of SHA-256 over the deployment and signing key", async () => {
    expect(
      await EnrollmentProtocol.deploymentFingerprint(vectors.serverProof.deploymentId, {
        kid: vectors.configSigningKey.kid,
        publicKey: vectors.configSigningKey.publicKey,
      }),
    ).toBe(vectors.deploymentFingerprint.fingerprint)
  })
})

describe("signed responses", () => {
  test("the TypeScript signer reproduces the vector enrolment response byte for byte", async () => {
    const privateKey = await ConfigSignature.importPrivateKey(vectors.configSigningKey.pkcs8)
    const header = await ConfigSignature.sign({
      privateKey,
      kid: vectors.configSigningKey.kid,
      typ: "enrollment",
      tenantId: vectors.serverProof.deploymentId,
      userId: vectors.serverProof.enrollmentId,
      version: EnrollmentProtocol.RESPONSE_VERSION_LABEL,
      rawBody: vectors.enrollmentResponse.rawBody,
      nonce: vectors.clientProof.nonce,
      audience: vectors.deviceKey.thumbprint,
      ttlSeconds: EnrollmentProtocol.RESPONSE_TTL_SECONDS,
      nowSeconds: vectors.enrollmentResponse.nowSeconds - 5,
    })
    expect(header).toBe(vectors.enrollmentResponse.header)
  })

  test("the vector enrolment response verifies with its server proof and audience", async () => {
    const body = EnrollmentProtocol.EnrollResponse.parse(JSON.parse(vectors.enrollmentResponse.rawBody))
    const result = await ConfigSignature.verify({
      header: vectors.enrollmentResponse.header,
      rawBody: vectors.enrollmentResponse.rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: body.signingKey,
      expectedNonce: vectors.clientProof.nonce,
      expectedAudience: vectors.deviceKey.thumbprint,
      nowSeconds: vectors.enrollmentResponse.nowSeconds,
    })
    expect(result.ok).toBe(true)
    expect(body.serverProof).toBe(vectors.serverProof.proof)
  })

  test("the vector revocation notice verifies against the pinned key", async () => {
    const result = await ConfigSignature.verify({
      header: vectors.revocationResponse.header,
      rawBody: vectors.revocationResponse.rawBody,
      typ: "revocation",
      anchor: {
        v: 1,
        tenantId: vectors.serverProof.deploymentId,
        keys: [{ kid: vectors.configSigningKey.kid, publicKey: vectors.configSigningKey.publicKey }],
      },
      expectedAudience: vectors.deviceKey.thumbprint,
      nowSeconds: vectors.revocationResponse.nowSeconds,
    })
    expect(result.ok).toBe(true)
  })

  test("the vector request parses with the shared schema", () => {
    expect(EnrollmentProtocol.EnrollRequest.safeParse(vectors.enrollmentRequest).success).toBe(true)
  })
})

describe("reported device details", () => {
  test("accepts RFC 1123 hostnames and rejects everything else", () => {
    expect(EnrollmentProtocol.isRfc1123Hostname("build-agent-07.corp.example")).toBe(true)
    expect(EnrollmentProtocol.isRfc1123Hostname("1host")).toBe(true)
    for (const bad of ["", "a..b", "-a", "a-", "a_b", "a b", "a.", ".a", "ä", "a".repeat(64)]) {
      expect(EnrollmentProtocol.isRfc1123Hostname(bad)).toBe(false)
    }
  })
})
