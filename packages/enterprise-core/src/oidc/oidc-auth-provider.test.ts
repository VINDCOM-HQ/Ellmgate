import { test, expect, describe, spyOn, beforeEach, afterEach } from "bun:test"
import { OidcAuthProvider } from "./oidc-auth-provider"
import { OidcDiscovery } from "@vindcom/enterprise-core/oidc/discovery"
import type { DiscoveryDocument } from "@vindcom/enterprise-core/oidc/types"
import { SignInFreshness } from "@vindcom/enterprise-core/oidc/sign-in-freshness"

const TOKEN_ENDPOINT = "https://idp.example.com/token"

const DISCOVERY: DiscoveryDocument = {
  issuer: "https://idp.example.com",
  authorization_endpoint: "https://idp.example.com/authorize",
  token_endpoint: TOKEN_ENDPOINT,
  jwks_uri: "https://idp.example.com/jwks",
}

const CONFIG: OidcAuthProvider.Config = {
  discoveryUrl: "https://idp.example.com/.well-known/openid-configuration",
  clientId: "agent-client-id",
  redirectUri: "https://localhost:19284/auth/callback",
  scopes: ["openid", "profile", "email", "offline_access"],
  adminConsoleUrl: "https://admin.example.com",
}

function makeIdToken(exp: number, aud = "agent-client-id"): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url")
  return `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ aud, exp, iss: "https://idp.example.com", sub: "user-1" })}.sig`
}

function mockTokenResponse(body: Record<string, unknown>): ReturnType<typeof spyOn> {
  return spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  )
}

describe("OidcAuthProvider.refreshTokens — carry-forward (gap G2)", () => {
  let discoverySpy: ReturnType<typeof spyOn>

  beforeEach(() => {
    OidcAuthProvider.clearCache()
    discoverySpy = spyOn(OidcDiscovery, "fetch").mockResolvedValue(DISCOVERY)
  })

  afterEach(() => {
    discoverySpy.mockRestore()
    OidcAuthProvider.clearCache()
  })

  test("carries previous id_token AND refresh_token forward when the refresh response omits both", async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const prevIdToken = makeIdToken(nowSec + 60)
    const previous: OidcAuthProvider.TokenSet = {
      accessToken: "old-access",
      refreshToken: "rt-old",
      idToken: prevIdToken,
      expiresAt: Date.now() + 60_000,
    }

    const fetchSpy = mockTokenResponse({ access_token: "new-access", expires_in: 3600 })

    const result = await OidcAuthProvider.refreshTokens(CONFIG, previous)

    expect(result.idToken).toBe(prevIdToken)
    expect(result.refreshToken).toBe("rt-old")
    expect(result.accessToken).toBe("new-access")

    expect(OidcAuthProvider.needsRefresh(result)).toBe(true)

    fetchSpy.mockRestore()
  })

  test("control: a far-future id_token exp does NOT force a refresh (idExp is the driver)", async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const prevIdToken = makeIdToken(nowSec + 3600)
    const previous: OidcAuthProvider.TokenSet = {
      accessToken: "old-access",
      refreshToken: "rt-old",
      idToken: prevIdToken,
      expiresAt: Date.now() + 60_000,
    }

    const fetchSpy = mockTokenResponse({ access_token: "new-access", expires_in: 3600 })

    const result = await OidcAuthProvider.refreshTokens(CONFIG, previous)

    expect(result.idToken).toBe(prevIdToken)
    expect(OidcAuthProvider.needsRefresh(result)).toBe(false)

    fetchSpy.mockRestore()
  })

  test("uses a fresh id_token / refresh_token when the IdP DOES return them", async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const previous: OidcAuthProvider.TokenSet = {
      accessToken: "old-access",
      refreshToken: "rt-old",
      idToken: makeIdToken(nowSec + 60),
      expiresAt: Date.now() + 60_000,
    }

    const freshIdToken = makeIdToken(nowSec + 3600)
    const fetchSpy = mockTokenResponse({
      access_token: "new-access",
      refresh_token: "rt-new",
      id_token: freshIdToken,
      expires_in: 3600,
    })

    const result = await OidcAuthProvider.refreshTokens(CONFIG, previous)

    expect(result.idToken).toBe(freshIdToken)
    expect(result.refreshToken).toBe("rt-new")
    expect(result.accessToken).toBe("new-access")

    fetchSpy.mockRestore()
  })

  test("buildAuthUrl includes nonce only when supplied, alongside PKCE S256 params", async () => {
    const withNonce = await OidcAuthProvider.buildAuthUrl(
      CONFIG,
      "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      "state-abc",
      "nonce-xyz",
    )
    const withoutNonce = await OidcAuthProvider.buildAuthUrl(
      CONFIG,
      "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      "state-abc",
    )

    const a = new URL(withNonce)
    expect(a.origin + a.pathname).toBe(DISCOVERY.authorization_endpoint)
    expect(a.searchParams.get("nonce")).toBe("nonce-xyz")
    expect(a.searchParams.get("state")).toBe("state-abc")
    expect(a.searchParams.get("response_type")).toBe("code")
    expect(a.searchParams.get("code_challenge_method")).toBe("S256")
    expect(a.searchParams.get("code_challenge")).toBeTruthy()
    expect(a.searchParams.get("redirect_uri")).toBe(CONFIG.redirectUri)

    expect(new URL(withoutNonce).searchParams.has("nonce")).toBe(false)
  })

  test("buildAuthUrl always asks for auth_time and forces a fresh login when required", async () => {
    const standard = new URL(
      await OidcAuthProvider.buildAuthUrl(CONFIG, "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "s"),
    )
    expect(standard.searchParams.get("max_age")).toBe(String(SignInFreshness.DEFAULT_MAX_AGE_SECONDS))
    expect(standard.searchParams.has("prompt")).toBe(false)

    const fresh = new URL(
      await OidcAuthProvider.buildAuthUrl(
        { ...CONFIG, freshSignIn: true },
        "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        "s",
      ),
    )
    expect(fresh.searchParams.get("prompt")).toBe("login")
    expect(fresh.searchParams.get("max_age")).toBe("0")
  })

  test("buildAuthUrl follows the provider's discovery metadata for the claims parameter and prompt values", async () => {
    discoverySpy.mockResolvedValue({
      ...DISCOVERY,
      claims_parameter_supported: true,
      prompt_values_supported: ["none", "consent", "select_account"],
    })
    const fresh = new URL(
      await OidcAuthProvider.buildAuthUrl(
        { ...CONFIG, freshSignIn: true },
        "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        "s",
      ),
    )
    expect(fresh.searchParams.get("prompt")).toBe("select_account")
    expect(fresh.searchParams.get("max_age")).toBe("0")
    expect(JSON.parse(fresh.searchParams.get("claims") ?? "null")).toEqual({
      id_token: { auth_time: { essential: true } },
    })
    discoverySpy.mockResolvedValue(DISCOVERY)
  })

  test("generateNonce returns unique 43-char URL-safe tokens", () => {
    const n1 = OidcAuthProvider.generateNonce()
    const n2 = OidcAuthProvider.generateNonce()
    expect(n1).not.toBe(n2)
    expect(n1).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  test("sends the previous refresh_token in the grant request body", async () => {
    const previous: OidcAuthProvider.TokenSet = {
      accessToken: "old-access",
      refreshToken: "rt-old",
      idToken: makeIdToken(Math.floor(Date.now() / 1000) + 3600),
      expiresAt: Date.now() + 60_000,
    }

    let capturedBody = ""
    const handler = async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "")
      return new Response(JSON.stringify({ access_token: "new-access", token_type: "Bearer", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(handler, { preconnect: globalThis.fetch.preconnect }),
    )

    await OidcAuthProvider.refreshTokens(CONFIG, previous)

    const params = new URLSearchParams(capturedBody)
    expect(params.get("grant_type")).toBe("refresh_token")
    expect(params.get("refresh_token")).toBe("rt-old")
    expect(params.get("client_id")).toBe("agent-client-id")

    fetchSpy.mockRestore()
  })
})
