import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { OidcAuthProvider } from "./oidc-auth-provider"
import { OidcDiscovery } from "@vindcom/enterprise-core/oidc/discovery"
import { IdTokenClaims } from "@vindcom/enterprise-core/oidc/id-token-claims"
import type { DiscoveryDocument } from "@vindcom/enterprise-core/oidc/types"

const ISSUER = "https://idp.example.com"
const ENTRA_TEMPLATE = "https://login.microsoftonline.com/{tenantid}/v2.0"
const TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad"
const NONCE = "n0nce"

const discovery = (issuer: string): DiscoveryDocument => ({
  issuer,
  authorization_endpoint: "https://idp.example.com/authorize",
  token_endpoint: "https://idp.example.com/token",
  jwks_uri: "https://idp.example.com/jwks",
})

const config = (overrides: Partial<OidcAuthProvider.Config> = {}): OidcAuthProvider.Config => ({
  discoveryUrl: "https://idp.example.com/.well-known/openid-configuration",
  clientId: "agent",
  redirectUri: "https://127.0.0.1:19284/auth/callback",
  scopes: ["openid"],
  adminConsoleUrl: "https://admin.example.com",
  ...overrides,
})

const nowSecs = () => Math.floor(Date.now() / 1000)

const idToken = (claims: Record<string, unknown>) =>
  [
    Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "sig",
  ].join(".")

const tokens = (claims: Record<string, unknown> | null): OidcAuthProvider.TokenSet => ({
  accessToken: "access",
  refreshToken: "refresh",
  idToken: claims ? idToken(claims) : undefined,
  expiresAt: Date.now() + 3_600_000,
})

const good = (overrides: Record<string, unknown> = {}) => ({
  iss: ISSUER,
  aud: "agent",
  nonce: NONCE,
  exp: nowSecs() + 600,
  auth_time: nowSecs(),
  ...overrides,
})

async function refusal(promise: Promise<void>): Promise<IdTokenClaims.Refusal | "accepted"> {
  try {
    await promise
    return "accepted"
  } catch (error) {
    if (error instanceof IdTokenClaims.Refused) return error.reason
    throw error
  }
}

describe("OidcAuthProvider.verifySignIn", () => {
  let discoverySpy: ReturnType<typeof spyOn>

  const advertise = (issuer: string) => {
    discoverySpy.mockResolvedValue(discovery(issuer))
  }

  beforeEach(() => {
    OidcAuthProvider.clearCache()
    discoverySpy = spyOn(OidcDiscovery, "fetch").mockResolvedValue(discovery(ISSUER))
  })

  afterEach(() => {
    discoverySpy.mockRestore()
    OidcAuthProvider.clearCache()
  })

  const check = (claims: Record<string, unknown> | null, overrides: Partial<OidcAuthProvider.Config> = {}) =>
    refusal(
      OidcAuthProvider.verifySignIn(config(overrides), tokens(claims), { nonce: NONCE, startedAtSecs: nowSecs() }),
    )

  test("accepts a token for this app from the discovered issuer", async () => {
    expect(await check(good())).toBe("accepted")
  })

  test("refuses a token from another issuer", async () => {
    expect(await check(good({ iss: "https://evil.example" }))).toBe("not_for_this_app")
  })

  test("refuses a token for another audience", async () => {
    expect(await check(good({ aud: "someone-else" }))).toBe("not_for_this_app")
  })

  test("refuses an expired token", async () => {
    expect(await check(good({ exp: nowSecs() - 3600 }))).toBe("mismatched")
  })

  test("refuses a sign-in without an ID token", async () => {
    expect(await check(null)).toBe("mismatched")
  })

  test("refuses a token that does not echo the nonce", async () => {
    expect(await check(good({ nonce: "other" }))).toBe("mismatched")
  })

  test("refuses a reused session when a fresh sign-in was required", async () => {
    const stale = good({ auth_time: nowSecs() - 7200 })
    expect(await check(stale, { freshSignIn: true })).toBe("stale_sign_in")
    expect(await check(stale)).toBe("accepted")
  })

  test("accepts an Entra template only for the configured tenant", async () => {
    advertise(ENTRA_TEMPLATE)
    const entra = (tenant: string) => good({ iss: `https://login.microsoftonline.com/${tenant}/v2.0`, tid: tenant })
    expect(await check(entra(TENANT), { tenantId: TENANT })).toBe("accepted")
    expect(await check(entra("72f988bf-86f1-41af-91ab-2d7cd011db47"), { tenantId: TENANT })).toBe("not_for_this_app")
    expect(await check(entra(TENANT))).toBe("tenant_not_configured")
  })
})

describe("OidcAuthProvider.Config", () => {
  test("defaults the redirect to the literal IPv4 loopback address", () => {
    const parsed = OidcAuthProvider.Config.parse({
      discoveryUrl: "https://idp.example.com/.well-known/openid-configuration",
      clientId: "agent",
      adminConsoleUrl: "https://admin.example.com",
    })
    expect(parsed.redirectUri).toBe("https://127.0.0.1:19284/auth/callback")
  })
})

test("native callbacks require HTTPS unless development is explicit", () => {
  const previous = process.env.ELLMGATE_ENV
  const node = process.env.NODE_ENV
  try {
    delete process.env.ELLMGATE_ENV
    for (const port of [19284, 19285, 19286]) {
      expect(() => OidcAuthProvider.requireRedirectTransport(`https://127.0.0.1:${port}/auth/callback`)).not.toThrow()
      expect(() => OidcAuthProvider.requireRedirectTransport(`http://127.0.0.1:${port}/auth/callback`)).toThrow("HTTPS")
    }
    process.env.ELLMGATE_ENV = "development"
    process.env.NODE_ENV = "development"
    expect(() => OidcAuthProvider.requireRedirectTransport("http://127.0.0.1:19284/auth/callback")).not.toThrow()
    process.env.NODE_ENV = "production"
    expect(() => OidcAuthProvider.requireRedirectTransport("http://127.0.0.1:19284/auth/callback")).toThrow("HTTPS")
  } finally {
    if (previous === undefined) delete process.env.ELLMGATE_ENV
    else process.env.ELLMGATE_ENV = previous
    if (node === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = node
  }
})
