import { describe, expect, test } from "bun:test"
import { IdentityProviderIssuer } from "./identity-provider-issuer"
import type { GatewayIdentityProvider } from "./identity-provider-types"

function provider(overrides: Partial<GatewayIdentityProvider> = {}): GatewayIdentityProvider {
  return {
    provider: "oidc",
    adminClientId: "console",
    agentClientIds: ["agent"],
    webuiClientId: null,
    additionalAudiences: [],
    tenantDirectoryId: "11111111-2222-4333-8444-555555555555",
    domain: null,
    discoveryUrl: "https://idp.example.com/realm/.well-known/openid-configuration",
    claimUserId: null,
    enabled: true,
    ...overrides,
  }
}

describe("the issuer of the configured identity provider", () => {
  test("is the discovery URL without the well-known path, as the gateway resolves it", () => {
    expect(IdentityProviderIssuer.of(provider())).toBe("https://idp.example.com/realm")
    expect(IdentityProviderIssuer.of(provider({ provider: "Entra", discoveryUrl: null }))).toBe(
      "https://login.microsoftonline.com/11111111-2222-4333-8444-555555555555/v2.0",
    )
    expect(IdentityProviderIssuer.of(provider({ provider: "okta", domain: "acme.okta.com", discoveryUrl: null }))).toBe(
      "https://acme.okta.com",
    )
  })

  test("is absent when no identity provider is in force for agents", () => {
    expect(IdentityProviderIssuer.of(null)).toBeNull()
    expect(IdentityProviderIssuer.of(provider({ enabled: false }))).toBeNull()
    expect(IdentityProviderIssuer.of(provider({ discoveryUrl: null }))).toBeNull()
    expect(IdentityProviderIssuer.of(provider({ discoveryUrl: "https://idp.example.com/keys" }))).toBeNull()
  })

  test("is absent for a provider whose agent tokens the console exchanges for its own", () => {
    expect(IdentityProviderIssuer.of(provider({ provider: "google", discoveryUrl: null }))).toBeNull()
  })
})
