import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

let mode: "oidc" | "local" = "local"
let cfg: Record<string, unknown> | null = null

mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => mode }))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: {
    current: () => cfg,
    ssoEnv: () => ({}),
  },
}))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  loadEnterpriseOidcLogin: async () => ({
    getProviderInfo: async () => ({
      idpType: "entra",
      clientId: "ADMIN-APP-A",
      scopes: ["openid", "profile", "email"],
      discoveryUrl: "https://login.microsoftonline.com/tid/v2.0/.well-known/openid-configuration",
    }),
  }),
}))
import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({ ADMIN_CONSOLE_URL: "http://localhost:5000" }) }))

const { GET } = await import("./+server")

async function call() {
  const res = await GET({} as never)
  const envelope = await res.json()
  return { res, envelope, body: envelope.data }
}

describe("GET /api/v1/sign-in-settings", () => {
  beforeEach(() => {
    mode = "local"
    cfg = null
  })

  it("answers in the house envelope without caching", async () => {
    const { res, envelope } = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    expect(Object.keys(envelope)).toEqual(["data"])
  })

  it("advertises the local issuer in community mode with no oidc fields", async () => {
    const { body } = await call()
    expect(body.mode).toBe("local")
    expect(body.localLoginEnabled).toBe(true)
    expect(body.issuer).toBe("http://localhost:5000")
    expect(body).not.toHaveProperty("tokenEndpoint")
    expect(body).not.toHaveProperty("authorizationEndpoint")
    expect(body.oidcProvider).toBeNull()
    expect(body.oidcClientId).toBeNull()
  })

  it("advertises App Reg B (agent public client) in enterprise mode, never the secret or App Reg A", async () => {
    mode = "oidc"
    cfg = { agentClientIds: ["AGENT-APP-B"], adminClientSecret: "shh" }
    const { body } = await call()
    expect(body.mode).toBe("oidc")
    expect(body.localLoginEnabled).toBe(false)
    expect(body.oidcProvider).toBe("entra")
    expect(body.oidcClientId).toBe("AGENT-APP-B")
    expect(body.oidcDiscoveryUrl).toContain(".well-known/openid-configuration")
    expect(body.oidcScopes).toBe("openid profile email")
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain("ADMIN-APP-A")
    expect(serialized).not.toContain("shh")
  })
})

afterAll(() => {
  mock.restore()
})
