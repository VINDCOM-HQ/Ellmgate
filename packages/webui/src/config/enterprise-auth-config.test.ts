import { describe, expect, it } from "bun:test"
import { toOidcConfig, type ResolvedEnterpriseConfig } from "./enterprise-auth-config"

const BASE: ResolvedEnterpriseConfig = {
  tenantId: "",
  clientId: "webui-web-client",
  adminConsoleUrl: "https://console.example.com/",
  scopes: ["openid", "profile", "email"],
  discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration",
  idpType: "google",
  redirectUri: "https://webui.example.com/auth/callback",
}

describe("toOidcConfig", () => {
  it("signs Google Workspace in through the console and exchanges the ID token at the console token endpoint", () => {
    const config = toOidcConfig(BASE)
    expect(config.tokenProxyBaseUrl).toBe("https://console.example.com")
    expect(config.tokenExchangeEndpoint).toBe("https://console.example.com/api/oidc/token")
    expect(config.clientId).toBe("webui-web-client")
  })

  it("talks to other identity providers directly, with no proxy and no exchange", () => {
    const config = toOidcConfig({
      ...BASE,
      idpType: "entra",
      discoveryUrl: "https://login.microsoftonline.com/t/v2.0/.well-known/openid-configuration",
    })
    expect(config.tokenProxyBaseUrl).toBeUndefined()
    expect(config.tokenExchangeEndpoint).toBeUndefined()
  })
})
