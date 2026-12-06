import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"

let mode: "oidc" | "local" = "local"
let cfg: Record<string, unknown> | null = null
let providerFails = false
let idpType = "entra"
let discoveryUrl = "https://login.example.com/tenant/v2.0/.well-known/openid-configuration"

mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => mode }))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { current: () => cfg, ssoEnv: () => ({}) },
}))
import * as actualLoader from "#lib/server/enterprise-loader.ts"
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...actualLoader,
  loadEnterpriseOidcLogin: async () => ({
    getProviderInfo: () => {
      if (providerFails) throw new Error("no provider")
      return { idpType, clientId: "ADMIN-APP", scopes: ["openid", "profile", "email"], discoveryUrl }
    },
  }),
}))
import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ADMIN_CONSOLE_URL: "https://console.example.com" }),
}))

const { currentSignInSettings } = await import("./sign-in-settings")

describe("currentSignInSettings", () => {
  beforeEach(() => {
    mode = "local"
    cfg = null
    providerFails = false
    idpType = "entra"
    discoveryUrl = "https://login.example.com/tenant/v2.0/.well-known/openid-configuration"
  })

  it("names the console local issuer and the registered Community clients", async () => {
    const settings = await currentSignInSettings()
    expect(settings).toEqual({
      consoleUrl: "https://console.example.com",
      edition: "community",
      provider: "local",
      issuer: "https://console.example.com",
      clientIds: { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" },
      scopes: ["openid", "profile", "email", "groups", "offline_access"],
      apiAudience: "ellmgate-gateway",
      tokenExchange: null,
    })
    expect(SignInSettings.parse(settings, { allowLoopbackHttp: false })).not.toBeNull()
  })

  it("names the agent client and the registered API audience for an identity provider", async () => {
    mode = "oidc"
    cfg = { agentClientIds: ["AGENT-APP"], additionalAudiences: ["api://ellmgate"], adminClientSecret: "shh" }
    const settings = await currentSignInSettings()
    expect(settings).toEqual({
      consoleUrl: "https://console.example.com",
      edition: "enterprise",
      provider: "entra",
      issuer: "https://login.example.com/tenant/v2.0",
      clientIds: { desktop: "AGENT-APP", tui: "AGENT-APP", vscode: "AGENT-APP" },
      scopes: ["openid", "profile", "email"],
      apiAudience: "api://ellmgate",
      tokenExchange: null,
    })
    expect(JSON.stringify(settings)).not.toContain("shh")
    expect(JSON.stringify(settings)).not.toContain("ADMIN-APP")
  })

  it("sends Google Workspace sign-ins to the console token exchange", async () => {
    mode = "oidc"
    idpType = "google"
    discoveryUrl = "https://accounts.google.com/.well-known/openid-configuration"
    cfg = { agentClientIds: ["AGENT-APP"], additionalAudiences: [] }
    const settings = await currentSignInSettings()
    expect(settings?.issuer).toBe("https://accounts.google.com")
    expect(settings?.apiAudience).toBe("ellmgate-gateway")
    expect(settings?.tokenExchange).toEqual({
      tokenEndpoint: "https://console.example.com/api/oidc/token",
      subjectTokenType: "urn:ietf:params:oauth:token-type:id_token",
    })
  })

  it("is not configured without an agent client or a usable provider", async () => {
    mode = "oidc"
    cfg = { agentClientIds: [], additionalAudiences: [] }
    expect(await currentSignInSettings()).toBeNull()
    cfg = { agentClientIds: ["AGENT-APP"], additionalAudiences: [] }
    providerFails = true
    expect(await currentSignInSettings()).toBeNull()
    providerFails = false
    discoveryUrl = "https://login.example.com/not-discovery"
    expect(await currentSignInSettings()).toBeNull()
  })
})

afterAll(() => {
  mock.restore()
})
