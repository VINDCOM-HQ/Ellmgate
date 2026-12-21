import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { OidcAuthProvider } from "./oidc-auth-provider"
import { OidcDiscovery } from "./discovery"
import { TokenExchange } from "./token-exchange"
import type { DiscoveryDocument } from "./types"

const ISSUER = "https://accounts.example.com"
const EXCHANGE = "https://console.example.com/api/oidc/token"

const DISCOVERY: DiscoveryDocument = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
}

const CONFIG: OidcAuthProvider.Config = {
  discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
  clientId: "agent-app",
  redirectUri: "https://127.0.0.1:19284/auth/callback",
  scopes: ["openid", "profile", "email"],
  adminConsoleUrl: "https://console.example.com",
  tokenExchangeEndpoint: EXCHANGE,
}

const nowSecs = () => Math.floor(Date.now() / 1000)

function idToken(claims: Record<string, unknown> = {}): string {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: ISSUER,
    aud: CONFIG.clientId,
    sub: "user-1",
    exp: nowSecs() + 3600,
    ...claims,
  })}.sig`
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
}

const exchanged = {
  access_token: "console.at.jwt",
  issued_token_type: TokenExchange.ACCESS_TOKEN_TYPE,
  token_type: "Bearer",
  expires_in: 900,
}

describe("OidcAuthProvider with a console token exchange", () => {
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

  test("a code sign-in exchanges the ID token and keeps only the console token as the access token", async () => {
    const google = idToken()
    fetchSpy = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ access_token: "opaque-google", id_token: google, expires_in: 3600 }))
      .mockResolvedValueOnce(json(exchanged))
    const tokens = await OidcAuthProvider.exchangeCode(CONFIG, "code", "verifier")
    expect(tokens.accessToken).toBe("console.at.jwt")
    expect(tokens.idToken).toBe(google)
    const [url, init] = fetchSpy.mock.calls[1] as [string, RequestInit]
    expect(url).toBe(EXCHANGE)
    expect(new URLSearchParams(String(init.body)).get("subject_token")).toBe(google)
  })

  test("a refresh exchanges the refreshed ID token again", async () => {
    const fresh = idToken({ iat: nowSecs() })
    fetchSpy = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ access_token: "opaque-google", id_token: fresh, expires_in: 3600 }))
      .mockResolvedValueOnce(json({ ...exchanged, access_token: "console.at.jwt.2" }))
    const tokens = await OidcAuthProvider.refreshTokens(CONFIG, {
      accessToken: "console.at.jwt",
      refreshToken: "rt",
      idToken: idToken(),
      expiresAt: Date.now(),
    })
    expect(tokens.accessToken).toBe("console.at.jwt.2")
    expect(
      new URLSearchParams(String((fetchSpy.mock.calls[1] as [string, RequestInit])[1].body)).get("subject_token"),
    ).toBe(fresh)
  })

  test("a sign-in without an ID token cannot be exchanged", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ access_token: "opaque-google" }))
    await expect(OidcAuthProvider.exchangeCode(CONFIG, "code", "verifier")).rejects.toBeInstanceOf(
      OidcAuthProvider.TokenResponseInvalid,
    )
  })

  test("without an exchange endpoint the identity provider access token is used", async () => {
    fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      json({ access_token: "idp-access", id_token: idToken(), expires_in: 3600 }),
    )
    const { tokenExchangeEndpoint: _, ...plain } = CONFIG
    const tokens = await OidcAuthProvider.exchangeCode(plain, "code", "verifier")
    expect(tokens.accessToken).toBe("idp-access")
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})
