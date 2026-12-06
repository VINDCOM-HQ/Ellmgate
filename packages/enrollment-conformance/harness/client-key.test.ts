import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeviceClient } from "./client-key"

const FIXTURES = join(import.meta.dir, "..", "..", "platform-core", "test", "fixtures", "enrollment")

type Vectors = {
  readonly userKey: { readonly seedHex: string; readonly publicKey: string; readonly thumbprint: string }
  readonly bearer: { readonly value: string; readonly ath: string }
  readonly fixed: { readonly consoleUrl: string; readonly enrollmentId: string; readonly userKeyId: string }
  readonly deviceAssertion: {
    readonly htm: string
    readonly htu: string
    readonly canonicalHtu: string
    readonly ts: number
    readonly nonce: string
    readonly message: string
    readonly header: string
  }
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as T
}

const vectors = fixture<Vectors>("user-key-vectors.json")
const htuCases = fixture<{ readonly htu: readonly { readonly input: string; readonly canonical: string }[] }>(
  "user-key-device-assertion.json",
).htu

function fromSeed(): Promise<DeviceClient.Key> {
  return DeviceClient.keyFromSeed(Uint8Array.from(Buffer.from(vectors.userKey.seedHex, "hex")))
}

describe("DeviceClient key material", () => {
  it("derives the fixture public key and thumbprint from the fixture seed", async () => {
    const key = await fromSeed()
    expect(key.publicKey).toBe(vectors.userKey.publicKey)
    expect(key.thumbprint).toBe(vectors.userKey.thumbprint)
  })

  it("generates distinct keys", async () => {
    const [first, second] = await Promise.all([DeviceClient.generateKey(), DeviceClient.generateKey()])
    expect(first.publicKey).not.toBe(second.publicKey)
    expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })
})

describe("DeviceClient.canonicalHtu", () => {
  it("matches every shared canonicalisation case", () => {
    for (const entry of htuCases) expect(DeviceClient.canonicalHtu(entry.input)).toBe(entry.canonical)
  })
})

describe("DeviceClient.assertion", () => {
  it("reproduces the shared device assertion vector byte for byte", async () => {
    const key = await fromSeed()
    const vector = vectors.deviceAssertion
    expect(
      DeviceClient.assertionMessage({
        htm: vector.htm,
        htu: vector.htu,
        ath: vectors.bearer.ath,
        ts: vector.ts,
        nonce: vector.nonce,
      }),
    ).toBe(vector.message)
    const header = await DeviceClient.assertion(key, {
      htm: vector.htm,
      htu: vector.htu,
      bearer: vectors.bearer.value,
      ts: vector.ts,
      nonce: vector.nonce,
    })
    expect(header).toBe(vector.header)
  })

  it("uses a fresh nonce for every request by default", async () => {
    const key = await fromSeed()
    const input = { htm: "GET", htu: "http://127.0.0.1:8787/v1/mcp/inventory", bearer: vectors.bearer.value }
    const [first, second] = await Promise.all([DeviceClient.assertion(key, input), DeviceClient.assertion(key, input)])
    expect(first.split(".")[1]).not.toBe(second.split(".")[1])
  })
})

describe("DeviceClient.registrationRequest", () => {
  it("builds a strict asserted registration whose proof verifies for this bearer only", async () => {
    const key = await fromSeed()
    const request = await DeviceClient.registrationRequest(key, {
      consoleUrl: `${vectors.fixed.consoleUrl}/`,
      enrollmentId: vectors.fixed.enrollmentId,
      bearer: vectors.bearer.value,
      osAccount: vectors.bearer.ath,
      platform: "linux",
    })
    const parsed = UserKeyProtocol.RegisterRequest.parse(request)
    expect(parsed.consoleUrl).toBe(vectors.fixed.consoleUrl)
    expect(parsed.makCosign).toBeUndefined()
    expect(await UserKeyProtocol.verifyRegisterProof(parsed, vectors.bearer.ath)).toBe(true)
    expect(await UserKeyProtocol.verifyRegisterProof(parsed, await UserKeyProtocol.ath("someone-else"))).toBe(false)
  })

  it("refuses a console URL that does not canonicalise", async () => {
    const key = await fromSeed()
    await expect(
      DeviceClient.registrationRequest(key, {
        consoleUrl: "ftp://console.example.com",
        enrollmentId: vectors.fixed.enrollmentId,
        bearer: vectors.bearer.value,
        osAccount: vectors.bearer.ath,
        platform: "linux",
      }),
    ).rejects.toThrow()
  })
})

describe("DeviceClient.proofHeaders", () => {
  it("signs the five user-key headers so the shared verifier accepts them", async () => {
    const key = await fromSeed()
    const headers = await DeviceClient.proofHeaders(key, {
      purpose: "config",
      enrollmentId: vectors.fixed.enrollmentId,
      userKeyId: vectors.fixed.userKeyId,
      bearer: vectors.bearer.value,
    })
    const read = UserKeyHeaders.readProofHeaders(new Headers(headers), "config")
    expect(read.kind).toBe("user-key")
    if (read.kind !== "user-key") return
    expect(await UserKeyHeaders.verifyUserKeyProof(key.publicKey, "config", read.proof, vectors.bearer.ath)).toBe(true)
  })
})

describe("DeviceClient.certificateHeader", () => {
  it("joins the certificate body and its signature with a dot", () => {
    expect(DeviceClient.certificateHeader({ body: "Ym9keQ", signature: "sig.v2" })).toBe("Ym9keQ.sig.v2")
  })
})

describe("DeviceClient.isDeviceRefusal", () => {
  it("recognises exactly the gateway device refusal codes", () => {
    for (const code of [
      "device_assertion_invalid",
      "device_revoked",
      "enrolled_device_required",
      "device_check_unavailable",
    ]) {
      expect(DeviceClient.isDeviceRefusal(code)).toBe(true)
    }
    for (const code of [null, "", "rate_limited", "identity_resolution_unavailable"]) {
      expect(DeviceClient.isDeviceRefusal(code)).toBe(false)
    }
  })
})

describe("DeviceClient.gatewayDeviceProof", () => {
  function segment(token: string, index: number): Record<string, unknown> {
    const part = token.split(".")[index] ?? ""
    return JSON.parse(new TextDecoder().decode(ConfigSignature.base64UrlDecode(part) ?? new Uint8Array())) as Record<
      string,
      unknown
    >
  }

  it("signs an EdDSA proof JWT bound to the request and the bearer", async () => {
    const key = await fromSeed()
    const proof = await DeviceClient.gatewayDeviceProof(key, {
      htm: "GET",
      htu: "https://gw.example.com:443/api/v1/mcp-inventory?x=1",
      bearer: vectors.bearer.value,
      ts: 1_700_000_000,
      nonce: "jti-1",
    })
    expect(DeviceClient.DEVICE_PROOF_HEADER).toBe("x-ellmgate-device-proof")
    expect(segment(proof, 0)).toEqual({
      typ: "dpop+jwt",
      alg: "EdDSA",
      jwk: { kty: "OKP", crv: "Ed25519", x: key.publicKey },
    })
    expect(segment(proof, 1)).toEqual({
      jti: "jti-1",
      htm: "GET",
      htu: "https://gw.example.com/api/v1/mcp-inventory",
      iat: 1_700_000_000,
      ath: vectors.bearer.ath,
    })
    const [header, claims, signature] = proof.split(".")
    const publicKey = await crypto.subtle.importKey(
      "raw",
      ConfigSignature.base64UrlDecode(key.publicKey) ?? new Uint8Array(),
      { name: "Ed25519" },
      false,
      ["verify"],
    )
    const verified = await crypto.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      ConfigSignature.base64UrlDecode(signature ?? "") ?? new Uint8Array(),
      new TextEncoder().encode(`${header}.${claims}`),
    )
    expect(verified).toBe(true)
  })
})
