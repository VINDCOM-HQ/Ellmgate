import { describe, it, expect, mock, spyOn, afterAll } from "bun:test"
import { IdentityProviderStore } from "./identity-provider-store"

let configured = false
spyOn(IdentityProviderStore, "isConfigured").mockImplementation(() => configured)

const { resolveAuthMode, ssoEnvConfigured, localAuthAllowedForTier, assertLocalAuthAllowed } = await import(
  "./auth-mode"
)

describe("auth-mode (identity-provider driven)", () => {
  it("is local when no identity provider is configured", () => {
    configured = false
    expect(resolveAuthMode()).toBe("local")
    expect(ssoEnvConfigured()).toBe(false)
  })

  it("is oidc once an identity provider is configured", () => {
    configured = true
    expect(resolveAuthMode()).toBe("oidc")
    expect(ssoEnvConfigured()).toBe(true)
  })

  it("keeps local auth available on every tier (owner break-glass survives in enterprise)", () => {
    for (const tier of ["community", "enterprise"] as const) {
      expect(localAuthAllowedForTier(tier)).toBe(true)
      expect(() => assertLocalAuthAllowed(tier)).not.toThrow()
    }
  })
})

afterAll(() => {
  mock.restore()
})
