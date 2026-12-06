import { describe, expect, it } from "bun:test"
import { ProviderFactory } from "./provider-factory"

const TENANT = "11111111-2222-4333-8444-555555555555"

describe("ProviderFactory.discoveryUrlFor", () => {
  it("builds the tenant-specific v2 discovery URL for Entra", () => {
    expect(ProviderFactory.discoveryUrlFor({ provider: "entra", tenantDirectoryId: TENANT })).toBe(
      `https://login.microsoftonline.com/${TENANT}/v2.0/.well-known/openid-configuration`,
    )
  })

  it("returns undefined for Entra without a tenant directory id", () => {
    expect(ProviderFactory.discoveryUrlFor({ provider: "entra" })).toBeUndefined()
  })

  it("ignores an explicit discovery URL for Entra so the tenant-specific issuer is always used", () => {
    expect(
      ProviderFactory.discoveryUrlFor({
        provider: "entra",
        tenantDirectoryId: TENANT,
        discoveryUrl: "https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration",
      }),
    ).toBe(`https://login.microsoftonline.com/${TENANT}/v2.0/.well-known/openid-configuration`)
  })

  it("uses the fixed Google discovery URL", () => {
    expect(ProviderFactory.discoveryUrlFor({ provider: "google" })).toBe(
      "https://accounts.google.com/.well-known/openid-configuration",
    )
  })

  for (const provider of ["okta", "auth0", "keycloak"]) {
    it(`prefers the domain for ${provider}`, () => {
      expect(
        ProviderFactory.discoveryUrlFor({
          provider,
          domain: "idp.example.com",
          discoveryUrl: "https://other.example.com/.well-known/openid-configuration",
        }),
      ).toBe("https://idp.example.com/.well-known/openid-configuration")
    })

    it(`falls back to the discovery URL for ${provider}`, () => {
      expect(
        ProviderFactory.discoveryUrlFor({
          provider,
          discoveryUrl: "https://idp.example.com/oauth2/default/.well-known/openid-configuration",
        }),
      ).toBe("https://idp.example.com/oauth2/default/.well-known/openid-configuration")
    })
  }

  it("uses the discovery URL for generic OIDC", () => {
    expect(
      ProviderFactory.discoveryUrlFor({
        provider: "oidc",
        discoveryUrl: "https://sso.example.com/.well-known/openid-configuration",
      }),
    ).toBe("https://sso.example.com/.well-known/openid-configuration")
  })

  it("normalises the provider name", () => {
    expect(ProviderFactory.discoveryUrlFor({ provider: " Google " })).toBe(
      "https://accounts.google.com/.well-known/openid-configuration",
    )
  })

  it("returns undefined for an unknown provider", () => {
    expect(
      ProviderFactory.discoveryUrlFor({
        provider: "acme",
        discoveryUrl: "https://sso.example.com/.well-known/openid-configuration",
      }),
    ).toBeUndefined()
  })

  it("normalises a domain pasted with a scheme or trailing slash", () => {
    for (const domain of ["https://acme.okta.com", "HTTP://acme.okta.com/", "acme.okta.com//", " acme.okta.com "]) {
      expect(ProviderFactory.discoveryUrlFor({ provider: "okta", domain })).toBe(
        "https://acme.okta.com/.well-known/openid-configuration",
      )
    }
  })

  it("keeps a Keycloak realm path in the domain", () => {
    expect(ProviderFactory.discoveryUrlFor({ provider: "keycloak", domain: "sso.example.com/realms/acme/" })).toBe(
      "https://sso.example.com/realms/acme/.well-known/openid-configuration",
    )
  })

  it("does not derive a Google discovery URL from the hosted domain", () => {
    expect(ProviderFactory.discoveryUrlFor({ provider: "google", domain: "acme.com" })).toBe(
      "https://accounts.google.com/.well-known/openid-configuration",
    )
  })

  it("treats blank inputs as absent", () => {
    expect(ProviderFactory.discoveryUrlFor({ provider: "okta", domain: "  ", discoveryUrl: "" })).toBeUndefined()
  })

  it("returns no config from env vars when the Entra tenant is whitespace", () => {
    expect(
      ProviderFactory.fromSsoEnvVars({ SSO_PROVIDER: "entra", SSO_CLIENT_ID: "c", SSO_TENANT_ID: "  " }),
    ).toBeNull()
  })

  it("keeps fromSsoEnvVars on the same rules", () => {
    const config = ProviderFactory.fromSsoEnvVars({
      SSO_PROVIDER: "entra",
      SSO_CLIENT_ID: "admin-client",
      SSO_TENANT_ID: TENANT,
    })
    expect(config?.discoveryUrl).toBe(ProviderFactory.discoveryUrlFor({ provider: "entra", tenantDirectoryId: TENANT }))
  })
})
