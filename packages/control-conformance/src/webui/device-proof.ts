import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto"

export const DEVICE_PROOF_HEADER = "x-ellmgate-device-proof"

type PublicJwk = { readonly kty: "EC"; readonly crv: "P-256"; readonly x: string; readonly y: string }

export type DeviceKey = { readonly privateKey: KeyObject; readonly publicJwk: PublicJwk }

function text(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url")
}

export function newDeviceKey(): DeviceKey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const jwk = publicKey.export({ format: "jwk" })
  if (typeof jwk.x !== "string" || typeof jwk.y !== "string") throw new Error("the device key has no P-256 coordinates")
  return { privateKey, publicJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y } }
}

export function proofUrl(url: string): string {
  const parsed = new URL(url)
  parsed.search = ""
  parsed.hash = ""
  return parsed.toString()
}

export function signProof(key: DeviceKey, method: string, url: string, accessToken: string, now: number): string {
  const header = { typ: "dpop+jwt", alg: "ES256", jwk: key.publicJwk }
  const claims = {
    jti: randomUUID(),
    htm: method.toUpperCase(),
    htu: proofUrl(url),
    iat: Math.floor(now / 1000),
    ath: createHash("sha256").update(accessToken).digest("base64url"),
  }
  const signingInput = `${text(header)}.${text(claims)}`
  const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: key.privateKey,
    dsaEncoding: "ieee-p1363",
  })
  return `${signingInput}.${signature.toString("base64url")}`
}
