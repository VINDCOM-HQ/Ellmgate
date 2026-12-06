import { describe, it, expect, afterAll, setDefaultTimeout } from "bun:test"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"
import { sql } from "drizzle-orm"
import { db } from "#db"
import { localIssuerKeyTable } from "#schema"
import { getActiveSigningKey, getPublicJwks, signLocalJwt } from "./local-issuer"
import { LocalTokens } from "./local-issuer-tokens"
import { env } from "#runtime-env"

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)

async function databaseReachable(): Promise<boolean> {
  try {
    await db().execute(sql`SELECT 1`)
    return true
  } catch {
    return false
  }
}

const available = await databaseReachable()

function base64UrlToBytes(value: string): Uint8Array {
  const pad = value.length % 4 === 0 ? "" : "=".repeat(4 - (value.length % 4))
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + pad)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(segment)))
}

describe.skipIf(!available)("local-issuer (integration — RS256 JWT verifiable against the JWKS)", () => {
  afterAll(async () => {
    await db().delete(localIssuerKeyTable)
  })

  function subject(overrides: Partial<LocalTokens.Subject> = {}): LocalTokens.Subject {
    return {
      issuer: env().ADMIN_CONSOLE_URL,
      subject: "11111111-1111-1111-1111-111111111111",
      tenantId: "22222222-2222-2222-2222-222222222222",
      groups: ["local_admin_group"],
      email: "owner@local.test",
      clientId: "ellmgate-tui",
      authTime: Math.floor(Date.now() / 1000),
      ...overrides,
    }
  }

  it("auto-generates and persists an RS256 signing key (toolless)", async () => {
    const key = await getActiveSigningKey()
    expect(key.alg).toBe("RS256")
    expect(key.kid).toBeTruthy()
    expect(key.publicJwk.kty).toBe("RSA")

    const jwks = await getPublicJwks()
    expect(jwks.keys.some((k) => k.kid === key.kid && k.use === "sig" && k.alg === "RS256")).toBe(true)
  })

  it("issues an at+jwt access token for the API audience, separate from the ID token", async () => {
    const access = await LocalTokens.issueAccessToken({ ...subject(), credentialVersion: 2 })
    const identity = await LocalTokens.issueIdToken({ ...subject(), nonce: "n0nce" })
    const [accessHeader, accessPayload] = access.token.split(".")
    const [idHeader, idPayload] = identity.token.split(".")
    expect(decodeSegment(accessHeader!)).toMatchObject({ alg: "RS256", typ: "at+jwt" })
    expect(decodeSegment(idHeader!)).toMatchObject({ alg: "RS256", typ: "JWT" })
    expect(decodeSegment(accessPayload!)).toMatchObject({
      aud: LocalTokens.API_AUDIENCE,
      client_id: "ellmgate-tui",
      cv: 2,
    })
    expect(decodeSegment(idPayload!)).toMatchObject({ aud: "ellmgate-tui", azp: "ellmgate-tui", nonce: "n0nce" })
    expect(access.token).not.toBe(identity.token)
  })

  it("produces a signature that verifies against the published JWKS (what the gateway does)", async () => {
    const { token } = await LocalTokens.issueAccessToken({ ...subject(), credentialVersion: 0 })
    const [headerSeg, payloadSeg, signatureSeg] = token.split(".")
    const header = decodeSegment(headerSeg!)

    const jwks = await getPublicJwks()
    const jwk = jwks.keys.find((k) => k.kid === header.kid)
    expect(jwk).toBeDefined()

    const publicKey = await crypto.subtle.importKey(
      "jwk",
      { kty: jwk!.kty, n: jwk!.n, e: jwk!.e, alg: jwk!.alg, use: jwk!.use },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    )
    const verified = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      publicKey,
      base64UrlToBytes(signatureSeg!),
      new TextEncoder().encode(`${headerSeg}.${payloadSeg}`),
    )
    expect(verified).toBe(true)
  })

  it("verifies a freshly issued access token round-trip", async () => {
    const { token } = await LocalTokens.issueAccessToken({
      ...subject({ subject: "user-1", tenantId: "tenant-1", groups: ["admins"], clientId: "ellmgate-webui" }),
      email: "u@example.com",
      credentialVersion: 4,
    })
    expect(await LocalTokens.verifyAccessToken(token, env().ADMIN_CONSOLE_URL)).toEqual({
      sub: "user-1",
      tid: "tenant-1",
      groups: ["admins"],
      email: "u@example.com",
      clientId: "ellmgate-webui",
      cv: 4,
    })
  })

  it("refuses an ID token, or any token not typed at+jwt, as an access token", async () => {
    const identity = await LocalTokens.issueIdToken(subject())
    await expect(LocalTokens.verifyAccessToken(identity.token, env().ADMIN_CONSOLE_URL)).rejects.toThrow()
    const now = Math.floor(Date.now() / 1000)
    const claims = LocalTokens.accessClaims({ ...subject(), credentialVersion: 0 }, now, "jti-1")
    const mistyped = await signLocalJwt(claims, "JWT")
    await expect(LocalTokens.verifyAccessToken(mistyped, env().ADMIN_CONSOLE_URL)).rejects.toThrow(
      "unexpected token type",
    )
  })

  it("refuses a malformed credential version", async () => {
    const now = Math.floor(Date.now() / 1000)
    const claims = LocalTokens.accessClaims({ ...subject(), credentialVersion: 0 }, now, "jti-2")
    for (const cv of ["1", -1, 1.5, null, Number.MAX_SAFE_INTEGER + 1]) {
      const token = await signLocalJwt({ ...claims, cv }, LocalTokens.ACCESS_TOKEN_TYP)
      await expect(LocalTokens.verifyAccessToken(token, env().ADMIN_CONSOLE_URL)).rejects.toThrow()
    }
  })

  it("rejects a token with a tampered signature", async () => {
    const { token } = await LocalTokens.issueAccessToken({ ...subject(), credentialVersion: 0 })
    const [h, p, s] = token.split(".")
    const flipped = s!.slice(0, -2) + (s!.slice(-2) === "AA" ? "BB" : "AA")
    await expect(LocalTokens.verifyAccessToken(`${h}.${p}.${flipped}`, env().ADMIN_CONSOLE_URL)).rejects.toThrow()
  })

  it("republishes the signing key after its row is wiped under a live process (no empty JWKS)", async () => {
    const key = await getActiveSigningKey()
    await db().delete(localIssuerKeyTable)

    const jwks = await getPublicJwks()
    expect(jwks.keys.some((k) => k.kid === key.kid && k.use === "sig")).toBe(true)

    const rows = await db().select().from(localIssuerKeyTable)
    expect(rows.some((r) => r.kid === key.kid && r.active === true)).toBe(true)

    const { token } = await LocalTokens.issueAccessToken({ ...subject({ subject: "user-1" }), credentialVersion: 0 })
    expect((await LocalTokens.verifyAccessToken(token, env().ADMIN_CONSOLE_URL)).sub).toBe("user-1")
  })
})
