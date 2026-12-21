import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { OidcAuthProvider } from "./oidc-auth-provider"
import { DeviceAuthorization } from "@vindcom/enterprise-core/oidc/device-authorization"
import { OidcDiscovery } from "@vindcom/enterprise-core/oidc/discovery"
import { IdTokenClaims } from "@vindcom/enterprise-core/oidc/id-token-claims"
import type { DiscoveryDocument } from "@vindcom/enterprise-core/oidc/types"

const savedTransportEnvironment = process.env.ELLMGATE_ENV
beforeEach(() => {
  process.env.ELLMGATE_ENV = "development"
})
afterEach(() => {
  if (savedTransportEnvironment === undefined) delete process.env.ELLMGATE_ENV
  else process.env.ELLMGATE_ENV = savedTransportEnvironment
})

type Reply = { status: number; body: string }
const json = (status: number, body: unknown): Reply => ({ status, body: JSON.stringify(body) })
const nowSecs = () => Math.floor(Date.now() / 1000)

const idToken = (claims: Record<string, unknown>) =>
  [
    Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "sig",
  ].join(".")

class FakePacer implements DeviceAuthorization.Pacer {
  now = Date.now()
  nowMs() {
    return this.now
  }
  async pause(ms: number) {
    this.now += ms
  }
}

let server: ReturnType<typeof Bun.serve> | null = null
const paths: string[] = []

function fakeIdp(token: (base: string) => Reply[]): string {
  paths.length = 0
  let queue: Reply[] | null = null
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      paths.push(url.pathname)
      await request.text()
      queue ??= token(url.origin)
      const reply =
        url.pathname === "/device"
          ? json(200, {
              device_code: "dev-1",
              user_code: "WDJB-MJHT",
              verification_uri: `${url.origin}/activate`,
              verification_uri_complete: `${url.origin}/activate?user_code=WDJB-MJHT`,
              expires_in: 900,
              interval: 5,
            })
          : (queue.shift() ?? json(400, { error: "authorization_pending" }))
      return new Response(reply.body, { status: reply.status, headers: { "Content-Type": "application/json" } })
    },
  })
  return `http://127.0.0.1:${server.port}`
}

const granted = (claims: Record<string, unknown>) =>
  json(200, {
    access_token: "access",
    token_type: "Bearer",
    refresh_token: "refresh",
    id_token: idToken(claims),
    expires_in: 3600,
  })

const good = (issuer: string, extra: Record<string, unknown> = {}) => ({
  iss: issuer,
  aud: "agent",
  sub: "user",
  exp: nowSecs() + 3600,
  auth_time: nowSecs(),
  ...extra,
})

const config = (overrides: Partial<OidcAuthProvider.Config> = {}): OidcAuthProvider.Config => ({
  discoveryUrl: "https://idp.example/.well-known/openid-configuration",
  clientId: "agent",
  redirectUri: "https://127.0.0.1:19284/auth/callback",
  scopes: ["openid", "offline_access"],
  adminConsoleUrl: "https://console.example",
  ...overrides,
})

describe("OidcAuthProvider.deviceLogin", () => {
  let discoverySpy: ReturnType<typeof spyOn>

  const advertise = (base: string, overrides: Partial<DiscoveryDocument> = {}) => {
    discoverySpy.mockResolvedValue({
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      jwks_uri: `${base}/jwks`,
      device_authorization_endpoint: `${base}/device`,
      ...overrides,
    })
  }

  beforeEach(() => {
    OidcAuthProvider.clearCache()
    discoverySpy = spyOn(OidcDiscovery, "fetch")
  })

  afterEach(() => {
    discoverySpy.mockRestore()
    OidcAuthProvider.clearCache()
    server?.stop(true)
    server = null
  })

  async function signIn(overrides: Partial<OidcAuthProvider.Config> = {}) {
    const prompts: OidcAuthProvider.DevicePrompt[] = []
    const pacer = new FakePacer()
    const started = pacer.now
    const outcome = await OidcAuthProvider.deviceLogin(config(overrides), {
      reason: "VS Code is connected to a remote machine.",
      onPrompt: (prompt) => prompts.push(prompt),
      pacer,
      allowLoopbackHttp: true,
    }).then(
      (tokens) => ({ tokens }),
      (error: unknown) => ({ error }),
    )
    return { outcome, prompts, started }
  }

  test("signs in once the user approves the code, after showing the code and the IdP host", async () => {
    const base = fakeIdp((origin) => [json(400, { error: "authorization_pending" }), granted(good(origin))])
    advertise(base)
    const { outcome, prompts, started } = await signIn()
    expect("tokens" in outcome).toBe(true)
    if ("tokens" in outcome) {
      expect(outcome.tokens.accessToken).toBe("access")
      expect(outcome.tokens.refreshToken).toBe("refresh")
      expect(outcome.tokens.idToken).toBeDefined()
    }
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toEqual({
      userCode: "WDJB-MJHT",
      verificationUri: `${base}/activate`,
      verificationUriComplete: `${base}/activate?user_code=WDJB-MJHT`,
      idpHost: new URL(base).host,
      expiresAtMs: started + 900_000,
      reason: "VS Code is connected to a remote machine.",
    })
  })

  test("reports a provider without device sign-in and sends no device request", async () => {
    const base = fakeIdp(() => [])
    advertise(base, { device_authorization_endpoint: undefined })
    const { outcome } = await signIn()
    expect("error" in outcome && (outcome.error as Error).message).toBe(DeviceAuthorization.MESSAGES.unsupported)
    expect(paths).toHaveLength(0)
  })

  test("treats an insecure device endpoint as no device sign-in", async () => {
    const base = fakeIdp(() => [])
    advertise(base, { device_authorization_endpoint: "http://idp.example/device" })
    const { outcome } = await signIn()
    expect("error" in outcome && (outcome.error as Error).message).toBe(DeviceAuthorization.MESSAGES.unsupported)
    expect(paths).toHaveLength(0)
  })

  test("refuses a token from another issuer", async () => {
    const base = fakeIdp(() => [granted(good("https://evil.example"))])
    advertise(base)
    const { outcome } = await signIn()
    expect("error" in outcome && (outcome.error as IdTokenClaims.Refused).reason).toBe("not_for_this_app")
  })

  test("refuses a grant without an ID token", async () => {
    const base = fakeIdp(() => [json(200, { access_token: "a", token_type: "Bearer", expires_in: 3600 })])
    advertise(base)
    const { outcome } = await signIn()
    expect("error" in outcome && (outcome.error as IdTokenClaims.Refused).reason).toBe("mismatched")
  })

  test("refuses a reused session when a fresh sign-in was required", async () => {
    const base = fakeIdp((origin) => [granted(good(origin, { auth_time: nowSecs() - 7200 }))])
    advertise(base)
    const { outcome } = await signIn({ freshSignIn: true })
    expect("error" in outcome && (outcome.error as IdTokenClaims.Refused).reason).toBe("stale_sign_in")
  })

  test("accepts an Entra template only for the configured tenant", async () => {
    const tenant = "9188040d-6c67-4c5b-b112-36a304b66dad"
    const entra = (issuedFor: string) =>
      granted(good(`https://login.microsoftonline.com/${issuedFor}/v2.0`, { tid: issuedFor }))
    const template = "https://login.microsoftonline.com/{tenantid}/v2.0"
    for (const [issuedFor, configured, expected] of [
      [tenant, tenant, "accepted"],
      ["72f988bf-86f1-41af-91ab-2d7cd011db47", tenant, "not_for_this_app"],
      [tenant, undefined, "tenant_not_configured"],
    ] as const) {
      OidcAuthProvider.clearCache()
      const base = fakeIdp(() => [entra(issuedFor)])
      advertise(base, { issuer: template })
      const { outcome } = await signIn({ tenantId: configured })
      const result = "tokens" in outcome ? "accepted" : (outcome.error as IdTokenClaims.Refused).reason
      expect(result).toBe(expected)
      server?.stop(true)
    }
  })
})
