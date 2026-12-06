import { describe, expect, it } from "bun:test"
import { ProviderFactory } from "@vindcom/enterprise-core/oidc/provider-factory"
import { applyIdentityProviderEnvRules, IDENTITY_ENV_VAR_NAMES } from "../src/lib/server/identity-provider-env-rules"

describe("identity-provider-env-rules", () => {
  it("IDENTITY_ENV_VAR_NAMES contains only SSO_* keys", () => {
    for (const name of IDENTITY_ENV_VAR_NAMES) {
      expect(name.startsWith("SSO_")).toBe(true)
    }
    expect(IDENTITY_ENV_VAR_NAMES).toContain("SSO_PROVIDER")
    expect(IDENTITY_ENV_VAR_NAMES).toContain("SSO_CLIENT_ID")
    expect(IDENTITY_ENV_VAR_NAMES).toContain("SSO_TENANT_ID")
  })

  it("applyIdentityProviderEnvRules passes SSO_* through and normalises whitespace", () => {
    const env = {
      SSO_PROVIDER: " entra ",
      SSO_CLIENT_ID: "client-abc",
      SSO_TENANT_ID: "  11111111-2222-3333-4444-555555555555  ",
    }
    const result = applyIdentityProviderEnvRules(env, env)
    expect(result.SSO_PROVIDER).toBe("entra")
    expect(result.SSO_CLIENT_ID).toBe("client-abc")
    expect(result.SSO_TENANT_ID).toBe("11111111-2222-3333-4444-555555555555")

    const config = ProviderFactory.resolve(result)
    expect(config).not.toBeNull()
    expect(config!.idpType).toBe("entra")
    expect(config!.discoveryUrl).toContain("login.microsoftonline.com")
  })
})
