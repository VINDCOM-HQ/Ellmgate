import { test, expect, describe, spyOn, beforeEach, afterEach } from "bun:test"
import { OidcAuthProvider } from "./oidc-auth-provider"
import { OidcDiscovery } from "@vindcom/enterprise-core/oidc/discovery"
import { IdTokenClaims } from "@vindcom/enterprise-core/oidc/id-token-claims"
import type { DiscoveryDocument } from "@vindcom/enterprise-core/oidc/types"
import { IdpRefusal } from "@vindcom/platform-core/auth/idp-refusal"

const ISSUER = "https://idp.example.com"

const DISCOVERY: DiscoveryDocument = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
}

const CONFIG: OidcAuthProvider.Config = {
  discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
  clientId: "agent-client-id",
  redirectUri: "https://localhost:19284/auth/callback",
  scopes: ["openid", "profile", "email", "offline_access"],
  adminConsoleUrl: "https://admin.example.com",
}

const nowSecs = () => Math.floor(Date.now() / 1000)

function idToken(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url")
  return `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: ISSUER,
    aud: CONFIG.clientId,
    sub: "user-1",
    exp: nowSecs() + 3600,
    ...claims,
  })}.sig`
}

function previous(): OidcAuthProvider.TokenSet {
  return {
    accessToken: "old-access",
    refreshToken: "rt-old",
    idToken: idToken({ exp: nowSecs() + 30 }),
    expiresAt: Date.now() + 30_000,
  }
}

function respond(status: number, body: unknown): ReturnType<typeof spyOn> {
  return spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  )
}

describe("OidcAuthProvider token endpoint conduct", () => {
  let discoverySpy: ReturnType<typeof spyOn>
  let fetchSpy: ReturnType<typeof spyOn> | undefined

  beforeEach(() => {
    OidcAuthProvider.clearCache()
    discoverySpy = spyOn(OidcDiscovery, "fetch").mockResolvedValue(DISCOVERY)
  })

  afterEach(() => {
    fetchSpy?.mockRestore()
    fetchSpy = undefined
    discoverySpy.mockRestore()
  })

  test("every token request carries a timeout signal", async () => {
    fetchSpy = respond(200, { access_token: "a", expires_in: 60 })
    await OidcAuthProvider.refreshTokens(CONFIG, previous())
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })

  test("a missing expires_in gets the default lifetime instead of NaN", async () => {
    fetchSpy = respond(200, { access_token: "a", token_type: "Bearer" })
    const before = Date.now()
    const result = await OidcAuthProvider.refreshTokens(CONFIG, previous())
    expect(Number.isFinite(result.expiresAt)).toBe(true)
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + OidcAuthProvider.DEFAULT_EXPIRES_IN_SECS * 1000)
  })

  test("a 200 without an access token is a typed invalid response", async () => {
    fetchSpy = respond(200, { token_type: "Bearer" })
    const failure = await OidcAuthProvider.exchangeCode(CONFIG, "code", "verifier").catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(OidcAuthProvider.TokenResponseInvalid)
  })

  test("an RFC 6749 error is typed and its body never reaches the message", async () => {
    const body = { error: "invalid_grant", error_description: "AADSTS50105: secret-tenant-detail" }
    fetchSpy = respond(400, body)
    const failure = await OidcAuthProvider.refreshTokens(CONFIG, previous()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(OidcAuthProvider.TokenEndpointRejected)
    expect(failure).toMatchObject({ status: 400, error: "invalid_grant" })
    expect(String((failure as Error).message)).not.toContain("secret-tenant-detail")
    expect(IdpRefusal.classifyError("enterprise", failure)).toBe("idp_refused")
  })

  test("a hostile error code is reduced to a fixed marker", async () => {
    fetchSpy = respond(400, { error: "drop table\r\nforged" })
    const failure = await OidcAuthProvider.exchangeCode(CONFIG, "code", "verifier").catch((error: unknown) => error)
    expect(failure).toMatchObject({ status: 400, error: null })
  })

  test("a refreshed id_token for a different subject is refused", async () => {
    fetchSpy = respond(200, { access_token: "a", expires_in: 60, id_token: idToken({ sub: "someone-else" }) })
    const failure = await OidcAuthProvider.refreshTokens(CONFIG, previous()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(IdTokenClaims.Refused)
  })

  test("a refreshed id_token for another client is refused", async () => {
    fetchSpy = respond(200, { access_token: "a", expires_in: 60, id_token: idToken({ aud: "another-client" }) })
    const failure = await OidcAuthProvider.refreshTokens(CONFIG, previous()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(IdTokenClaims.Refused)
  })

  test("a refreshed id_token from another issuer is refused", async () => {
    fetchSpy = respond(200, {
      access_token: "a",
      expires_in: 60,
      id_token: idToken({ iss: "https://evil.example.com" }),
    })
    const failure = await OidcAuthProvider.refreshTokens(CONFIG, previous()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(IdTokenClaims.Refused)
  })

  test("a valid refreshed id_token for the same subject is kept", async () => {
    const fresh = idToken({})
    fetchSpy = respond(200, { access_token: "a", expires_in: 60, id_token: fresh })
    const result = await OidcAuthProvider.refreshTokens(CONFIG, previous())
    expect(result.idToken).toBe(fresh)
  })
})
