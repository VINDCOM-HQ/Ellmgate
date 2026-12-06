import { describe, expect, it } from "bun:test"
import {
  DEVICE_PROOF_HEADER,
  gatewayAuthHeaders,
  signProof,
  withoutCallerCredentials,
  type DeviceProofKey,
  type DeviceProofPublicJwk,
} from "./device-proof"

const ALGORITHM: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-256" }
const SIGN_PARAMS: EcdsaParams = { name: "ECDSA", hash: "SHA-256" }

function base64urlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
  const bin = atob(padded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64urlToBytes(segment))) as Record<string, unknown>
}

async function makeDeviceKey(): Promise<{ deviceKey: DeviceProofKey; pair: CryptoKeyPair }> {
  const pair = await crypto.subtle.generateKey(ALGORITHM, false, ["sign", "verify"])
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey
  const publicJwk: DeviceProofPublicJwk = { kty: "EC", crv: "P-256", x: jwk.x as string, y: jwk.y as string }
  return { deviceKey: { privateKey: pair.privateKey, publicJwk }, pair }
}

const HTU = "https://gw.example.com/v1/chat/completions"
const BEARER = "eyJ.fake.bearer-token-value"

describe("device proof signProof", () => {
  it("builds a header with typ=dpop+jwt, alg=ES256 and a public EC P-256 JWK", async () => {
    const { deviceKey } = await makeDeviceKey()
    const proof = await signProof({ deviceKey, method: "POST", url: HTU, accessToken: BEARER })
    const [headerSeg] = proof.split(".")
    const header = decodeJsonSegment(headerSeg)

    expect(header.typ).toBe("dpop+jwt")
    expect(header.alg).toBe("ES256")
    const jwk = header.jwk as Record<string, unknown>
    expect(jwk).toEqual({ kty: "EC", crv: "P-256", x: deviceKey.publicJwk.x, y: deviceKey.publicJwk.y })
    expect(jwk.d).toBeUndefined()
  })

  it("sets claims jti/htm/htu/iat/ath with htm upper-cased and htu query-stripped", async () => {
    const { deviceKey } = await makeDeviceKey()
    const before = Math.floor(Date.now() / 1000)
    const proof = await signProof({
      deviceKey,
      method: "post",
      url: `${HTU}?model=x#frag`,
      accessToken: BEARER,
    })
    const after = Math.floor(Date.now() / 1000)
    const claims = decodeJsonSegment(proof.split(".")[1])

    expect(claims.htm).toBe("POST")
    expect(claims.htu).toBe(HTU)
    expect(typeof claims.jti).toBe("string")
    expect((claims.jti as string).length).toBeGreaterThan(0)
    expect(typeof claims.iat).toBe("number")
    expect(claims.iat as number).toBeGreaterThanOrEqual(before)
    expect(claims.iat as number).toBeLessThanOrEqual(after)

    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(BEARER)))
    let bin = ""
    for (const b of digest) bin += String.fromCharCode(b)
    const expectedAth = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    expect(claims.ath).toBe(expectedAth)
  })

  it("produces a signature that verifies against the embedded public JWK (JOSE r||s, not DER)", async () => {
    const { deviceKey } = await makeDeviceKey()
    const proof = await signProof({ deviceKey, method: "GET", url: HTU, accessToken: BEARER })
    const [headerSeg, claimsSeg, sigSeg] = proof.split(".")

    const verifyKey = await crypto.subtle.importKey("jwk", deviceKey.publicJwk, ALGORITHM, false, ["verify"])
    const signingInput = new TextEncoder().encode(`${headerSeg}.${claimsSeg}`)
    const signature = base64urlToBytes(sigSeg)

    expect(signature.length).toBe(64)
    const ok = await crypto.subtle.verify(SIGN_PARAMS, verifyKey, signature, signingInput)
    expect(ok).toBe(true)
  })

  it("uses a fresh jti on every call (replay-distinct proofs)", async () => {
    const { deviceKey } = await makeDeviceKey()
    const a = decodeJsonSegment(
      (await signProof({ deviceKey, method: "POST", url: HTU, accessToken: BEARER })).split(".")[1],
    )
    const b = decodeJsonSegment(
      (await signProof({ deviceKey, method: "POST", url: HTU, accessToken: BEARER })).split(".")[1],
    )
    expect(a.jti).not.toBe(b.jti)
  })

  it("binds ath to the exact bearer (different token → different ath)", async () => {
    const { deviceKey } = await makeDeviceKey()
    const a = decodeJsonSegment(
      (await signProof({ deviceKey, method: "POST", url: HTU, accessToken: BEARER })).split(".")[1],
    )
    const b = decodeJsonSegment(
      (await signProof({ deviceKey, method: "POST", url: HTU, accessToken: "different-token" })).split(".")[1],
    )
    expect(a.ath).not.toBe(b.ath)
  })

  it("generates the private key as non-extractable (cannot be exported)", async () => {
    const { deviceKey, pair } = await makeDeviceKey()
    expect(pair.privateKey.extractable).toBe(false)
    expect(pair.publicKey.extractable).toBe(true)
    await expect(crypto.subtle.exportKey("jwk", deviceKey.privateKey)).rejects.toThrow()
  })
})

describe("gateway auth headers", () => {
  it("pairs the bearer with the device proof header and never sends a DPoP header", async () => {
    const headers = await gatewayAuthHeaders(
      "post",
      HTU,
      BEARER,
      async (method, url, token) => `${method} ${url} ${token}`,
    )
    expect(DEVICE_PROOF_HEADER).toBe("x-ellmgate-device-proof")
    expect(headers).toEqual({
      authorization: `Bearer ${BEARER}`,
      "x-ellmgate-device-proof": `POST ${HTU} ${BEARER}`,
    })
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain("dpop")
  })

  it("drops every caller supplied credential or proof header", () => {
    const headers = withoutCallerCredentials({
      Authorization: "Bearer injected",
      DPoP: "proof",
      "x-ellmgate-device-proof": "proof",
      "content-type": "application/json",
    })
    expect(headers.get("authorization")).toBeNull()
    expect(headers.get("dpop")).toBeNull()
    expect(headers.get(DEVICE_PROOF_HEADER)).toBeNull()
    expect(headers.get("content-type")).toBe("application/json")
  })
})
