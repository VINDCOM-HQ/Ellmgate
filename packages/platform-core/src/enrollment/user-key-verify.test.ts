import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { UserKeyVerify } from "./user-key-verify"
import { UserKeyDocuments } from "./user-key-documents"
import { UserKeyProtocol } from "./user-key-protocol"

const FIXTURES = path.join(import.meta.dir, "../../test/fixtures/enrollment")
const PKCS8_PREFIX = "302e020100300506032b657004220420"

const SignedResponse = z.object({ nowSeconds: z.number(), rawBody: z.string(), header: z.string() })

const Vectors = z.object({
  fixed: z.object({
    consoleUrl: z.string(),
    deploymentId: z.string(),
    enrollmentId: z.string(),
    userKeyId: z.string(),
    subject: z.string(),
    ts: z.number(),
    enrollNonce: z.string(),
    proofNonce: z.string(),
    registerNonce: z.string(),
  }),
  configSigningKey: z.object({ seedHex: z.string(), kid: z.string(), publicKey: z.string() }),
  deviceKey: z.object({ thumbprint: z.string() }),
  userKey: z.object({ thumbprint: z.string() }),
  mak: z.object({ thumbprint: z.string() }),
  enrollV2: z.object({ enrollmentKeyHex: z.string(), response: SignedResponse }),
  machineAttestation: z.object({ response: SignedResponse }),
  registration: z.object({ response: SignedResponse }),
  deviceCert: z.object({
    nowSeconds: z.number(),
    rawBody: z.string(),
    body: z.string(),
    signature: z.string(),
    header: z.string(),
  }),
  revocationV2: z.object({ userKey: SignedResponse, machine: SignedResponse }),
})

const Expect = z.strictObject({
  nonce: z.string().optional(),
  audience: z.string().optional(),
  enrollmentId: z.string().optional(),
  userKeyId: z.string().optional(),
  makThumbprint: z.string().optional(),
  subject: z.string().optional(),
})

const SignedFile = z.strictObject({
  anchor: z.strictObject({
    deploymentId: z.string(),
    keys: z.array(z.strictObject({ kid: z.string(), publicKey: z.string() })),
  }),
  cases: z.array(
    z.strictObject({
      name: z.string(),
      kind: z.enum(["registration", "revocation", "device_cert", "machine-attestation"]),
      header: z.string(),
      rawBody: z.string(),
      nowSeconds: z.number(),
      expect: Expect,
      valid: z.boolean(),
    }),
  ),
})

const vectors = Vectors.parse(await Bun.file(path.join(FIXTURES, "user-key-vectors.json")).json())
const signedFile = SignedFile.parse(await Bun.file(path.join(FIXTURES, "user-key-signed-responses.json")).json())
const fixed = vectors.fixed
const anchor: ConfigSignature.TrustAnchor = {
  v: 1,
  tenantId: signedFile.anchor.deploymentId,
  keys: signedFile.anchor.keys,
}

function required(value: string | undefined, name: string): string {
  if (value === undefined) throw new Error(`fixture case is missing ${name}`)
  return value
}

type Case = z.infer<typeof SignedFile>["cases"][number]

async function verifyCase(entry: Case): Promise<unknown> {
  const expect = entry.expect
  switch (entry.kind) {
    case "registration":
      return UserKeyVerify.verifyRegisterResponse({
        header: entry.header,
        rawBody: entry.rawBody,
        anchor,
        nonce: required(expect.nonce, "nonce"),
        userKeyThumbprint: required(expect.audience, "audience"),
        enrollmentId: required(expect.enrollmentId, "enrollmentId"),
        nowSeconds: entry.nowSeconds,
      })
    case "revocation":
      return UserKeyVerify.verifyRevocationNoticeV2({
        header: entry.header,
        rawBody: entry.rawBody,
        anchor,
        proofNonce: required(expect.nonce, "nonce"),
        userKeyThumbprint: required(expect.audience, "audience"),
        userKeyId: required(expect.userKeyId, "userKeyId"),
        enrollmentId: required(expect.enrollmentId, "enrollmentId"),
        nowSeconds: entry.nowSeconds,
      })
    case "device_cert":
      return UserKeyVerify.verifyDeviceCert({
        value: entry.header,
        anchor,
        subject: required(expect.subject, "subject"),
        nowSeconds: entry.nowSeconds,
      })
    case "machine-attestation":
      return UserKeyVerify.verifyMachineAttestationResponse({
        header: entry.header,
        rawBody: entry.rawBody,
        anchor,
        proofNonce: required(expect.nonce, "nonce"),
        deviceKeyThumbprint: required(expect.audience, "audience"),
        enrollmentId: required(expect.enrollmentId, "enrollmentId"),
        makThumbprint: required(expect.makThumbprint, "makThumbprint"),
        nowSeconds: entry.nowSeconds,
      })
  }
}

describe("user-key-signed-responses.json", () => {
  test("covers every kind with valid and invalid cases", () => {
    for (const kind of ["registration", "revocation", "device_cert", "machine-attestation"] as const) {
      const cases = signedFile.cases.filter((entry) => entry.kind === kind)
      expect(cases.some((entry) => entry.valid)).toBe(true)
      expect(cases.some((entry) => !entry.valid)).toBe(true)
    }
  })

  for (const entry of signedFile.cases) {
    test(`${entry.valid ? "accepts" : "refuses"} ${entry.name}`, async () => {
      const result = await verifyCase(entry)
      expect(result !== null).toBe(entry.valid)
    })
  }

  test("an anchor without a deployment refuses every response", async () => {
    const result = await UserKeyVerify.verifyRegisterResponse({
      header: vectors.registration.response.header,
      rawBody: vectors.registration.response.rawBody,
      anchor: { v: 1, keys: anchor.keys },
      nonce: fixed.registerNonce,
      userKeyThumbprint: vectors.userKey.thumbprint,
      enrollmentId: fixed.enrollmentId,
      nowSeconds: vectors.registration.response.nowSeconds,
    })
    expect(result).toBeNull()
  })
})

describe("byte-for-byte signing", () => {
  async function signer() {
    return crypto.subtle.importKey(
      "pkcs8",
      Buffer.from(PKCS8_PREFIX + vectors.configSigningKey.seedHex, "hex"),
      { name: "Ed25519" },
      false,
      ["sign"],
    )
  }

  test("the TypeScript signer reproduces the registration response header", async () => {
    const header = await ConfigSignature.sign({
      privateKey: await signer(),
      kid: vectors.configSigningKey.kid,
      typ: "user_key",
      tenantId: fixed.deploymentId,
      userId: fixed.userKeyId,
      version: UserKeyProtocol.RESPONSE_VERSION_LABEL_USER_KEY,
      rawBody: vectors.registration.response.rawBody,
      nonce: fixed.registerNonce,
      audience: vectors.userKey.thumbprint,
      ttlSeconds: ConfigSignature.BOUND_TTL_SECONDS,
      nowSeconds: fixed.ts,
    })
    expect(header).toBe(vectors.registration.response.header)
  })

  test("the TypeScript signer reproduces the device certificate", async () => {
    const signature = await ConfigSignature.sign({
      privateKey: await signer(),
      kid: vectors.configSigningKey.kid,
      typ: "device_cert",
      tenantId: fixed.deploymentId,
      userId: fixed.subject,
      version: UserKeyProtocol.DEVICE_CERT_VERSION_LABEL,
      rawBody: vectors.deviceCert.rawBody,
      audience: UserKeyProtocol.DEVICE_CERT_AUDIENCE,
      ttlSeconds: UserKeyProtocol.DEVICE_CERT_TTL_SECONDS,
      nowSeconds: fixed.ts,
    })
    expect(signature).toBe(vectors.deviceCert.signature)
    expect(UserKeyDocuments.deviceCertHeader(vectors.deviceCert.rawBody, signature)).toBe(vectors.deviceCert.header)
  })

  test("the TypeScript signer reproduces both revocation notices", async () => {
    for (const vector of [vectors.revocationV2.userKey, vectors.revocationV2.machine]) {
      const header = await ConfigSignature.sign({
        privateKey: await signer(),
        kid: vectors.configSigningKey.kid,
        typ: "revocation",
        tenantId: fixed.deploymentId,
        userId: fixed.userKeyId,
        version: UserKeyProtocol.REVOCATION_VERSION_LABEL_V2,
        rawBody: vector.rawBody,
        nonce: fixed.proofNonce,
        audience: vectors.userKey.thumbprint,
        ttlSeconds: ConfigSignature.BOUND_TTL_SECONDS,
        nowSeconds: fixed.ts,
      })
      expect(header).toBe(vector.header)
    }
  })
})

describe("verified documents", () => {
  test("the registration response yields its embedded device certificate", async () => {
    const response = await UserKeyVerify.verifyRegisterResponse({
      header: vectors.registration.response.header,
      rawBody: vectors.registration.response.rawBody,
      anchor,
      nonce: fixed.registerNonce,
      userKeyThumbprint: vectors.userKey.thumbprint,
      enrollmentId: fixed.enrollmentId,
      nowSeconds: vectors.registration.response.nowSeconds,
    })
    expect(response?.userKeyId).toBe(fixed.userKeyId)
    if (!response) return
    const cert = await UserKeyVerify.verifyDeviceCert({
      value: UserKeyDocuments.deviceCertValue(response.deviceCert),
      anchor,
      subject: fixed.subject,
      nowSeconds: vectors.deviceCert.nowSeconds,
    })
    expect(cert?.userKeyThumbprint).toBe(vectors.userKey.thumbprint)
  })

  test("both revocation scopes verify and report their scope", async () => {
    const context = {
      anchor,
      proofNonce: fixed.proofNonce,
      userKeyThumbprint: vectors.userKey.thumbprint,
      userKeyId: fixed.userKeyId,
      enrollmentId: fixed.enrollmentId,
    }
    const user = await UserKeyVerify.verifyRevocationNoticeV2({
      ...context,
      header: vectors.revocationV2.userKey.header,
      rawBody: vectors.revocationV2.userKey.rawBody,
      nowSeconds: vectors.revocationV2.userKey.nowSeconds,
    })
    const machine = await UserKeyVerify.verifyRevocationNoticeV2({
      ...context,
      header: vectors.revocationV2.machine.header,
      rawBody: vectors.revocationV2.machine.rawBody,
      nowSeconds: vectors.revocationV2.machine.nowSeconds,
    })
    expect(user?.scope).toBe("user_key")
    expect(user?.reregister).toBe(true)
    expect(machine?.scope).toBe("machine")
  })

  test("the device certificate header splits into body and signature", () => {
    expect(UserKeyDocuments.parseDeviceCertHeader(vectors.deviceCert.header)).toEqual({
      rawBody: vectors.deviceCert.rawBody,
      signature: vectors.deviceCert.signature,
    })
    for (const bad of [
      "",
      "abc",
      `${vectors.deviceCert.body}.x`,
      `${vectors.deviceCert.header}.x`,
      `!${vectors.deviceCert.header}`,
    ]) {
      expect(UserKeyDocuments.parseDeviceCertHeader(bad)).toBeNull()
    }
  })
})

describe("enrol response v2", () => {
  const enrollmentKey = Uint8Array.from(Buffer.from(vectors.enrollV2.enrollmentKeyHex, "hex"))
  const context = {
    header: vectors.enrollV2.response.header,
    rawBody: vectors.enrollV2.response.rawBody,
    consoleUrl: fixed.consoleUrl,
    nonce: fixed.enrollNonce,
    deviceKeyThumbprint: vectors.deviceKey.thumbprint,
    enrollmentKey,
    makThumbprint: vectors.mak.thumbprint,
    nowSeconds: vectors.enrollV2.response.nowSeconds,
  }

  test("verifies on first use with the server proof naming the MAK", async () => {
    const result = await UserKeyVerify.verifyEnrollResponseV2(context)
    expect(result?.makThumbprint).toBe(vectors.mak.thumbprint)
  })

  test("is refused when the console names another MAK or none", async () => {
    expect(
      await UserKeyVerify.verifyEnrollResponseV2({ ...context, makThumbprint: vectors.userKey.thumbprint }),
    ).toBeNull()
    expect(await UserKeyVerify.verifyEnrollResponseV2({ ...context, makThumbprint: null })).toBeNull()
  })

  test("is refused for another console, nonce or device key", async () => {
    expect(
      await UserKeyVerify.verifyEnrollResponseV2({ ...context, consoleUrl: "https://other.example.com" }),
    ).toBeNull()
    expect(await UserKeyVerify.verifyEnrollResponseV2({ ...context, nonce: fixed.proofNonce })).toBeNull()
    expect(
      await UserKeyVerify.verifyEnrollResponseV2({ ...context, deviceKeyThumbprint: vectors.userKey.thumbprint }),
    ).toBeNull()
  })
})
