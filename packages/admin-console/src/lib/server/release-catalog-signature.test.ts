import { describe, expect, it } from "bun:test"
import { generateKeyPairSync, sign } from "node:crypto"
import { parseReleaseCatalogKeys, verifyReleaseCatalog } from "./release-catalog-signature"

const now = new Date("2026-12-09T00:00:00Z")
const timestamp = now.getTime() / 1000
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
const pin = { ...publicKey.export({ format: "jwk" }), kid: "fixture-release" }
const keys = parseReleaseCatalogKeys(JSON.stringify({ keys: [pin] }))
if (!keys) throw new Error("Invalid fixture public key")

const artifact = {
  artifactId: "gateway-2-0-1",
  component: "gateway",
  target: "oci",
  version: "2.0.1",
  digest: "sha256:" + "a".repeat(64),
}

const catalog = {
  schemaVersion: 1,
  edition: "community",
  channel: "stable",
  revision: 3,
  issuedAt: timestamp - 60,
  expiresAt: timestamp + 3600,
  artifacts: [artifact],
}

function signed(payload: unknown, headerOverrides: Record<string, unknown> = {}): string {
  const header = Buffer.from(JSON.stringify({
    alg: "ES256",
    kid: "fixture-release",
    typ: "application/vnd.ellmgate.community-release-catalog+json",
    ...headerOverrides,
  })).toString("base64url")
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  const input = `${header}.${body}`
  const signature = sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" })
  return `${input}.${signature.toString("base64url")}`
}

const options = { edition: "community", channel: "stable", now, keys } as const

describe("Community release catalog signature", () => {
  it("verifies an exact signed artifact catalog using the configured public key", () => {
    const first = verifyReleaseCatalog(signed(catalog), options)
    expect(first?.catalog).toEqual(catalog)
    expect(first?.payloadHash).toMatch(/^[a-f0-9]{64}$/)
    expect(verifyReleaseCatalog(signed(catalog), options)?.payloadHash).toBe(first?.payloadHash)
  })

  it("declines a tampered payload, unknown key, algorithm change, remote key URL, and wrong type", () => {
    const [header, , signature] = signed(catalog).split(".")
    const tampered = Buffer.from(JSON.stringify({ ...catalog, revision: 99 })).toString("base64url")
    for (const jws of [
      `${header}.${tampered}.${signature}`,
      signed(catalog, { kid: "different-key" }),
      signed(catalog, { alg: "none" }),
      signed(catalog, { jku: "https://keys.example.test/key" }),
      signed(catalog, { typ: "application/jose" }),
    ]) expect(verifyReleaseCatalog(jws, options)).toBeNull()
  })

  it("declines wrong-edition, wrong-channel, future and expired metadata", () => {
    for (const override of [
      { edition: "enterprise" },
      { channel: "beta" },
      { issuedAt: timestamp + 1 },
      { expiresAt: timestamp },
    ]) expect(verifyReleaseCatalog(signed({ ...catalog, ...override }), options)).toBeNull()
  })

  it("declines duplicate targets, prereleases on stable, invalid digests and non-catalog fields", () => {
    for (const artifacts of [
      [artifact, { ...artifact, artifactId: "duplicate" }],
      [{ ...artifact, version: "2.0.1-beta.1" }],
      [{ ...artifact, digest: "sha256:short" }],
      [{ ...artifact, url: "https://files.example.test/image" }],
    ]) expect(verifyReleaseCatalog(signed({ ...catalog, artifacts }), options)).toBeNull()
  })

  it("declines a duplicate pin or signing material in the key configuration", () => {
    expect(parseReleaseCatalogKeys(JSON.stringify({ keys: [pin, pin] }))).toBeNull()
    expect(parseReleaseCatalogKeys(JSON.stringify({
      keys: [{ ...privateKey.export({ format: "jwk" }), kid: "signing" }],
    }))).toBeNull()
  })
})
