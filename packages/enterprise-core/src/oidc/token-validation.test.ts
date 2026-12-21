import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { UrlValidation as RealUrlValidation } from "@vindcom/platform-core/security/url-validation"

const PUBLIC_TEST_ADDRESS = "93.184.216.34"
const REAL_URL_VALIDATION = { ...RealUrlValidation }

mock.module("@vindcom/platform-core/security/url-validation", () => ({
  UrlValidation: {
    ...REAL_URL_VALIDATION,
    safeFetchPinned: (url: string, init?: Omit<RequestInit, "redirect">) =>
      REAL_URL_VALIDATION.safeFetchPinned(url, init, {
        resolve: async () => [PUBLIC_TEST_ADDRESS],
        transport: async (request) => globalThis.fetch(request.url, { ...request.init, redirect: "manual" }),
      }),
  },
}))

const { OidcToken } = await import("./token-validation")
import type { ValidationConfig } from "./types"

describe("OIDC token purpose", () => {
  const typedToken = (typ: string) => `${Buffer.from(JSON.stringify({ typ })).toString("base64url")}..`

  it("accepts only the relying party in the browser ID token audience", () => {
    const token = typedToken("JWT")
    expect(OidcToken.isBrowserIdToken(token, { aud: "console" }, "console", "entra")).toBe(true)
    expect(OidcToken.isBrowserIdToken(token, { aud: "other" }, "console", "entra")).toBe(false)
    expect(OidcToken.isBrowserIdToken(token, { aud: ["console", "other"] }, "console", "entra")).toBe(false)
    expect(OidcToken.isBrowserIdToken(token, { aud: "console", azp: "other" }, "console", "entra")).toBe(false)
  })

  it("requires the configured access token profile and separates it from sign-in", () => {
    const claims = { aud: "console", iat: 1, client_id: "console", jti: "token-identifier" }
    expect(OidcToken.isAccessToken(typedToken("at+jwt"), claims, "oidc")).toBe(true)
    expect(OidcToken.isAccessToken(typedToken("at+jwt"), { aud: "console" }, "oidc")).toBe(false)
    expect(OidcToken.isAccessToken(typedToken("JWT"), claims, "entra")).toBe(false)
    expect(OidcToken.isAccessToken(typedToken("JWT"), { scp: "gateway.invoke" }, "entra")).toBe(true)
    expect(OidcToken.isAccessToken(typedToken("unrelated+jwt"), { scp: "gateway.invoke" }, "entra")).toBe(false)
    expect(OidcToken.isBrowserIdToken(typedToken("at+jwt"), claims, "console", "oidc")).toBe(false)
    expect(OidcToken.isBrowserIdToken(typedToken("unrelated+jwt"), claims, "console", "oidc")).toBe(false)
  })
})

function mockFetch(handler: (input: Parameters<typeof fetch>[0]) => Promise<Response>): typeof fetch {
  return Object.assign(handler, { preconnect: globalThis.fetch.preconnect })
}

async function buildSignedJwt(kid: string): Promise<{ token: string; jwk: Record<string, unknown> }> {
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )

  const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as Record<string, unknown>
  const jwk = { kid, kty: publicJwk.kty, n: publicJwk.n, e: publicJwk.e }

  const now = Math.floor(Date.now() / 1000)
  const header = { alg: "RS256", kid, typ: "JWT" }
  const payload = {
    iss: "https://issuer.example.com",
    sub: "user-123",
    aud: "client-abc",
    exp: now + 3600,
    iat: now,
  }

  const b64url = (obj: unknown): string => Buffer.from(JSON.stringify(obj), "utf-8").toString("base64url")
  const signingInput = `${b64url(header)}.${b64url(payload)}`
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(signingInput),
  )
  const token = `${signingInput}.${Buffer.from(signature).toString("base64url")}`

  return { token, jwk }
}

const config: ValidationConfig = {
  issuer: "https://issuer.example.com",
  jwksUri: "https://issuer.example.com/jwks",
  clientId: "client-abc",
  clockSkewToleranceSecs: 60,
}

describe("OidcToken.verifyAndDecode — JWK purpose validation (CWE-347)", () => {
  const realFetch = globalThis.fetch
  const kid = "test-key-1"
  let token: string
  let jwk: Record<string, unknown>

  beforeEach(async () => {
    OidcToken.clearJwksCache()
    const built = await buildSignedJwt(kid)
    token = built.token
    jwk = built.jwk
  })

  afterEach(() => {
    globalThis.fetch = realFetch
    OidcToken.clearJwksCache()
  })

  function mockJwks(keys: Array<Record<string, unknown>>): void {
    globalThis.fetch = mockFetch(async () => new Response(JSON.stringify({ keys }), { status: 200 }))
  }

  it("accepts a signing key with use:'sig'", async () => {
    mockJwks([{ ...jwk, use: "sig", alg: "RS256" }])
    const claims = await OidcToken.verifyAndDecode(token, config)
    expect(claims.sub).toBe("user-123")
  })

  it("accepts a key with no 'use' field (RFC 7517: use is optional)", async () => {
    mockJwks([{ ...jwk }])
    const claims = await OidcToken.verifyAndDecode(token, config)
    expect(claims.sub).toBe("user-123")
  })

  it("rejects an RSA key marked use:'enc' under the matching kid", async () => {
    mockJwks([{ ...jwk, use: "enc" }])
    await expect(OidcToken.verifyAndDecode(token, config)).rejects.toThrow(/No matching signing key/)
  })

  it("rejects a non-RSA key (kty:'EC') under the matching kid", async () => {
    mockJwks([{ kid, kty: "EC", crv: "P-256", x: "abc", y: "def" }])
    await expect(OidcToken.verifyAndDecode(token, config)).rejects.toThrow(/No matching signing key/)
  })

  it("rejects a key missing n/e under the matching kid", async () => {
    mockJwks([{ kid, kty: "RSA", use: "sig" }])
    await expect(OidcToken.verifyAndDecode(token, config)).rejects.toThrow(/No matching signing key/)
  })

  it("rejects a key whose alg is not RS256", async () => {
    mockJwks([{ ...jwk, use: "sig", alg: "RS512" }])
    await expect(OidcToken.verifyAndDecode(token, config)).rejects.toThrow(/No matching signing key/)
  })

  it("selects the sig key when both an enc and a sig key share the kid", async () => {
    mockJwks([
      { ...jwk, use: "enc" },
      { ...jwk, use: "sig" },
    ])
    const claims = await OidcToken.verifyAndDecode(token, config)
    expect(claims.sub).toBe("user-123")
  })
})

describe("OidcToken.fetchJwksFromNetwork — SSRF guard on jwks_uri", () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
    OidcToken.clearJwksCache()
  })

  it("rejects a jwks_uri pointing at the cloud metadata IP", async () => {
    OidcToken.clearJwksCache()
    let fetched = false
    globalThis.fetch = mockFetch(async () => {
      fetched = true
      return new Response("{}", { status: 200 })
    })
    await expect(OidcToken.fetchJwks("https://169.254.169.254/jwks")).rejects.toThrow()
    expect(fetched).toBe(false)
  })
  it("refuses a key set that does not parse as a JWKS", async () => {
    OidcToken.clearJwksCache()
    globalThis.fetch = mockFetch(async () => new Response(JSON.stringify({ keys: [{ kty: "RSA" }] }), { status: 200 }))
    await expect(OidcToken.fetchJwks("https://issuer.example.com/jwks")).rejects.toThrow("not a valid key set")
  })

  it("refuses a key set larger than the read cap without parsing it", async () => {
    OidcToken.clearJwksCache()
    const padding = " ".repeat(OidcToken.MAX_JWKS_BYTES + 1)
    globalThis.fetch = mockFetch(async () => new Response(`{"keys":[]}${padding}`, { status: 200 }))
    await expect(OidcToken.fetchJwks("https://issuer.example.com/jwks")).rejects.toThrow("not a valid key set")
  })
})

describe("OidcToken.validateClaims on a caller-supplied clock", () => {
  const config: ValidationConfig = {
    issuer: "https://issuer.example.com",
    jwksUri: "https://issuer.example.com/jwks",
    clientId: "client-abc",
    clockSkewToleranceSecs: 30,
  }
  const issuedAt = Math.floor(Date.now() / 1000)
  const claims = { iss: config.issuer, sub: "user-123", aud: "client-abc", iat: issuedAt, exp: issuedAt + 3600 }

  it("accepts a token the system clock still sees as valid", () => {
    expect(OidcToken.validateClaims(claims, config)).toEqual({ valid: true })
  })

  it("refuses the same token as expired once the caller's clock is past its expiry", () => {
    const later = { ...config, nowMs: (issuedAt + 7200) * 1000 }
    expect(OidcToken.validateClaims(claims, later)).toMatchObject({ valid: false, code: "token_expired" })
  })

  it("refuses a token that is not valid yet on the caller's clock", () => {
    const earlier = { ...config, nowMs: (issuedAt - 7200) * 1000 }
    const notYet = { ...claims, nbf: issuedAt }
    expect(OidcToken.validateClaims(notYet, earlier)).toMatchObject({ valid: false, code: "token_expired" })
  })
})

describe("OidcToken.extractClaims issuer fallback warning", () => {
  const mapping = { userId: "sub", email: "email", displayName: "name" }

  afterEach(() => {
    OidcToken.unbindWarningLogger()
  })

  it("warns once per issuer through the bound logger and never writes to the console", () => {
    const warned: Array<{ message: string; meta: Record<string, unknown> | undefined }> = []
    OidcToken.bindWarningLogger({ warn: (message, meta) => warned.push({ message, meta }) })
    const consoleWarn = mock(() => undefined)
    const original = console.warn
    console.warn = consoleWarn
    try {
      const issuer = "https://issuer-fallback.example.test"
      const claims = { iss: issuer, sub: "subject-1", email: "person@example.test" }
      expect(OidcToken.extractClaims(claims, mapping).tenantDirectoryId).toBe(issuer)
      OidcToken.extractClaims(claims, mapping)
      expect(warned).toEqual([
        {
          message: "oidc issuer used as tenant directory id; set SSO_TENANT_ID",
          meta: { event: "oidc_issuer_tenant_fallback", issuer },
        },
      ])
      expect(JSON.stringify(warned)).not.toContain("person@example.test")
      expect(consoleWarn).not.toHaveBeenCalled()
    } finally {
      console.warn = original
    }
  })

  it("does not warn when a tenant directory id is configured", () => {
    const warned: string[] = []
    OidcToken.bindWarningLogger({ warn: (message) => warned.push(message) })
    OidcToken.extractClaims({ iss: "https://issuer-configured.example.test", sub: "s" }, mapping, "directory-1")
    expect(warned).toEqual([])
  })
})

describe("OidcToken.extractClaims reserved built-in groups", () => {
  const mapping = { userId: "sub", email: "email", displayName: "name", groups: "groups" }

  it("drops an identity provider group named like the console owner group, whatever its case or padding", () => {
    const extracted = OidcToken.extractClaims(
      {
        iss: "https://idp.example.test",
        sub: "attacker",
        groups: ["engineering", "local_admin_group", "LOCAL_ADMIN_GROUP", " local_admin_group ", "local_admin_group​"],
      },
      mapping,
      "directory-1",
    )
    expect(extracted.groups).toEqual(["engineering"])
  })

  it("keeps ordinary string groups and drops non-string entries", () => {
    const extracted = OidcToken.extractClaims(
      { iss: "https://idp.example.test", sub: "person", groups: ["ops", 42, null, "auditors"] },
      mapping,
      "directory-1",
    )
    expect(extracted.groups).toEqual(["ops", "auditors"])
  })

  it("returns no groups when the claim is missing or not a list", () => {
    expect(OidcToken.extractClaims({ iss: "i", sub: "s" }, mapping, "d").groups).toEqual([])
    expect(OidcToken.extractClaims({ iss: "i", sub: "s", groups: "local_admin_group" }, mapping, "d").groups).toEqual(
      [],
    )
  })
})
