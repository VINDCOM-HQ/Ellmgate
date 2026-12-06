import { test, expect, describe } from "bun:test"
import { ProviderFactory } from "../src/oidc/provider-factory"

describe("ProviderFactory", () => {
  describe("fromSsoEnvVars — unified SSO_* path", () => {
    test("builds Entra config from SSO_* vars", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "entra",
        SSO_CLIENT_ID: "client-abc",
        SSO_TENANT_ID: "11111111-2222-3333-4444-555555555555",
      })

      expect(config).not.toBeNull()
      expect(config!.idpType).toBe("entra")
      expect(config!.discoveryUrl).toBe(
        "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0/.well-known/openid-configuration",
      )
      expect(config!.clientId).toBe("client-abc")
      expect(config!.clientSecret).toBeUndefined()
      expect(config!.scopes).toEqual(["openid", "profile", "email", "offline_access"])
      expect(config!.claimMapping.userId).toBe("oid")
      expect(config!.claimMapping.tenantId).toBe("tid")
      expect(config!.tenantDirectoryId).toBe("11111111-2222-3333-4444-555555555555")
      expect(config!.additionalAudiences).toEqual([])
    })

    test("builds Google config with auto-discovered URL and no offline_access", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "google",
        SSO_CLIENT_ID: "google-client",
        SSO_CLIENT_SECRET: "google-secret",
      })

      expect(config).not.toBeNull()
      expect(config!.idpType).toBe("google")
      expect(config!.discoveryUrl).toBe("https://accounts.google.com/.well-known/openid-configuration")
      expect(config!.scopes).toEqual(["openid", "profile", "email"])
      expect(config!.scopes).not.toContain("offline_access")
    })

    test("builds Okta config from domain", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "okta",
        SSO_CLIENT_ID: "okta-client",
        SSO_DOMAIN: "myorg.okta.com",
      })

      expect(config).not.toBeNull()
      expect(config!.idpType).toBe("okta")
      expect(config!.discoveryUrl).toBe("https://myorg.okta.com/.well-known/openid-configuration")
      expect(config!.claimMapping.groups).toBe("groups")
    })

    test("builds Auth0 config from domain", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "auth0",
        SSO_CLIENT_ID: "auth0-client",
        SSO_DOMAIN: "myorg.auth0.com",
      })

      expect(config).not.toBeNull()
      expect(config!.idpType).toBe("auth0")
      expect(config!.discoveryUrl).toBe("https://myorg.auth0.com/.well-known/openid-configuration")
    })

    test("builds Keycloak config from domain", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "keycloak",
        SSO_CLIENT_ID: "kc-client",
        SSO_DOMAIN: "keycloak.myorg.com/realms/myrealm",
      })

      expect(config).not.toBeNull()
      expect(config!.idpType).toBe("keycloak")
      expect(config!.discoveryUrl).toBe("https://keycloak.myorg.com/realms/myrealm/.well-known/openid-configuration")
      expect(config!.claimMapping.groups).toBe("groups")
    })

    test("builds generic OIDC config from discovery URL", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "oidc",
        SSO_CLIENT_ID: "generic-client",
        SSO_DISCOVERY_URL: "https://auth.example.com/.well-known/openid-configuration",
      })

      expect(config).not.toBeNull()
      expect(config!.idpType).toBe("oidc")
      expect(config!.discoveryUrl).toBe("https://auth.example.com/.well-known/openid-configuration")
      expect(config!.claimMapping.userId).toBe("sub")
    })

    test("returns null for unknown provider", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "unknown",
        SSO_CLIENT_ID: "client",
      })
      expect(config).toBeNull()
    })

    test("returns null when Entra missing SSO_TENANT_ID", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "entra",
        SSO_CLIENT_ID: "client",
      })
      expect(config).toBeNull()
    })

    test("returns null when Okta missing SSO_DOMAIN", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "okta",
        SSO_CLIENT_ID: "client",
      })
      expect(config).toBeNull()
    })

    test("applies custom scopes", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "oidc",
        SSO_CLIENT_ID: "client",
        SSO_DISCOVERY_URL: "https://auth.example.com/.well-known/openid-configuration",
        SSO_SCOPES: "openid profile custom_scope",
      })

      expect(config!.scopes).toEqual(["openid", "profile", "custom_scope"])
    })

    test("applies claim mapping overrides", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "oidc",
        SSO_CLIENT_ID: "client",
        SSO_DISCOVERY_URL: "https://auth.example.com/.well-known/openid-configuration",
        SSO_CLAIM_USER_ID: "custom_uid",
        SSO_CLAIM_EMAIL: "custom_mail",
        SSO_CLAIM_GROUPS: "custom_roles",
      })

      expect(config!.claimMapping.userId).toBe("custom_uid")
      expect(config!.claimMapping.email).toBe("custom_mail")
      expect(config!.claimMapping.groups).toBe("custom_roles")
    })

    test("merges SSO_ADDITIONAL_AUDIENCES and SSO_AGENT_CLIENT_IDS", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "entra",
        SSO_CLIENT_ID: "client",
        SSO_TENANT_ID: "tenant",
        SSO_ADDITIONAL_AUDIENCES: "aud-1, aud-2",
        SSO_AGENT_CLIENT_IDS: "agent-1, agent-2",
      })

      expect(config!.additionalAudiences).toEqual(["aud-1", "aud-2", "agent-1", "agent-2"])
    })

    test("Google strips offline_access even from custom scopes", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "google",
        SSO_CLIENT_ID: "client",
        SSO_SCOPES: "openid profile email offline_access",
      })

      expect(config!.scopes).toEqual(["openid", "profile", "email"])
    })

    test("includes client secret when provided", () => {
      const config = ProviderFactory.fromSsoEnvVars({
        SSO_PROVIDER: "entra",
        SSO_CLIENT_ID: "client",
        SSO_CLIENT_SECRET: "secret-123",
        SSO_TENANT_ID: "tenant",
      })

      expect(config!.clientSecret).toBe("secret-123")
    })
  })

  describe("resolve — SSO_* only", () => {
    test("resolves Entra config from SSO_* vars", () => {
      const config = ProviderFactory.resolve({
        SSO_PROVIDER: "entra",
        SSO_CLIENT_ID: "sso-client",
        SSO_TENANT_ID: "11111111-2222-3333-4444-555555555555",
      })

      expect(config).not.toBeNull()
      expect(config!.idpType).toBe("entra")
      expect(config!.clientId).toBe("sso-client")
    })

    test("returns null when no SSO configured at all", () => {
      expect(ProviderFactory.resolve({})).toBeNull()
    })

    test("returns null when only SSO_PROVIDER set without SSO_CLIENT_ID", () => {
      expect(ProviderFactory.resolve({ SSO_PROVIDER: "entra" })).toBeNull()
    })
  })

  describe("resolve — only SSO_* variables are read", () => {
    test("returns null when only ENTRA_* or OIDC_* variables are set", () => {
      expect(
        ProviderFactory.resolve({
          ENTRA_TENANT_ID: "11111111-2222-3333-4444-555555555555",
          ENTRA_CLIENT_ID: "entra-client",
          OIDC_DISCOVERY_URL: "https://auth.example.com/.well-known/openid-configuration",
          OIDC_CLIENT_ID: "oidc-client",
        }),
      ).toBeNull()
    })
  })

  describe("isSsoConfigured", () => {
    test("returns true for SSO_* vars", () => {
      expect(ProviderFactory.isSsoConfigured({ SSO_PROVIDER: "entra", SSO_CLIENT_ID: "client" })).toBe(true)
    })

    test("returns false for legacy ENTRA_* vars (no longer counted)", () => {
      expect(ProviderFactory.isSsoConfigured({ ENTRA_TENANT_ID: "tenant", ENTRA_CLIENT_ID: "client" })).toBe(false)
    })

    test("returns false for legacy OIDC_* vars (no longer counted)", () => {
      expect(
        ProviderFactory.isSsoConfigured({ OIDC_DISCOVERY_URL: "https://example.com", OIDC_CLIENT_ID: "client" }),
      ).toBe(false)
    })

    test("returns false when nothing configured", () => {
      expect(ProviderFactory.isSsoConfigured({})).toBe(false)
    })

    test("returns false with only partial SSO_* config", () => {
      expect(ProviderFactory.isSsoConfigured({ SSO_PROVIDER: "entra" })).toBe(false)
    })
  })
})
