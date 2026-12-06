import { test, expect, describe } from "bun:test"
import { ClaimExtractors } from "../src/oidc/claim-extractors"
import type { IdpType } from "../src/oidc/types"

describe("ClaimExtractors", () => {
  describe("getPreset", () => {
    test("returns Entra preset with oid/tid claims", () => {
      const preset = ClaimExtractors.getPreset("entra")
      expect(preset.userId).toBe("oid")
      expect(preset.email).toBe("email")
      expect(preset.emailFallback).toBe("preferred_username")
      expect(preset.displayName).toBe("name")
      expect(preset.groups).toBe("groups")
      expect(preset.tenantId).toBe("tid")
    })

    test("returns Okta preset with sub claim and groups", () => {
      const preset = ClaimExtractors.getPreset("okta")
      expect(preset.userId).toBe("sub")
      expect(preset.email).toBe("email")
      expect(preset.displayName).toBe("name")
      expect(preset.groups).toBe("groups")
      expect(preset.emailFallback).toBeUndefined()
      expect(preset.tenantId).toBeUndefined()
    })

    test("returns Auth0 preset with sub claim (no groups)", () => {
      const preset = ClaimExtractors.getPreset("auth0")
      expect(preset.userId).toBe("sub")
      expect(preset.email).toBe("email")
      expect(preset.displayName).toBe("name")
      expect(preset.groups).toBeUndefined()
    })

    test("returns Keycloak preset with groups support", () => {
      const preset = ClaimExtractors.getPreset("keycloak")
      expect(preset.userId).toBe("sub")
      expect(preset.groups).toBe("groups")
    })

    test("returns Google preset with sub claim", () => {
      const preset = ClaimExtractors.getPreset("google")
      expect(preset.userId).toBe("sub")
      expect(preset.email).toBe("email")
      expect(preset.groups).toBeUndefined()
    })

    test("returns generic OIDC preset with sub claim", () => {
      const preset = ClaimExtractors.getPreset("oidc")
      expect(preset.userId).toBe("sub")
      expect(preset.email).toBe("email")
      expect(preset.displayName).toBe("name")
      expect(preset.groups).toBeUndefined()
    })

    test("all IdP types have valid presets", () => {
      const types: IdpType[] = ["entra", "oidc", "okta", "auth0", "keycloak", "google"]
      for (const idpType of types) {
        const preset = ClaimExtractors.getPreset(idpType)
        expect(preset.userId).toBeDefined()
        expect(preset.email).toBeDefined()
        expect(preset.displayName).toBeDefined()
      }
    })
  })

  describe("mergeWithOverrides", () => {
    test("returns preset unchanged when no overrides provided", () => {
      const merged = ClaimExtractors.mergeWithOverrides("entra", {})
      const preset = ClaimExtractors.getPreset("entra")
      expect(merged).toEqual(preset)
    })

    test("overrides specific claim mappings", () => {
      const merged = ClaimExtractors.mergeWithOverrides("oidc", {
        userId: "custom_id",
        email: "custom_email",
      })
      expect(merged.userId).toBe("custom_id")
      expect(merged.email).toBe("custom_email")
      expect(merged.displayName).toBe("name")
    })

    test("adds groups mapping to provider without default groups", () => {
      const merged = ClaimExtractors.mergeWithOverrides("auth0", {
        groups: "https://example.com/roles",
      })
      expect(merged.groups).toBe("https://example.com/roles")
      expect(merged.userId).toBe("sub")
    })

    test("ignores undefined override values", () => {
      const merged = ClaimExtractors.mergeWithOverrides("entra", {
        userId: undefined,
        email: undefined,
      })
      expect(merged.userId).toBe("oid")
      expect(merged.email).toBe("email")
    })

    test("override takes precedence over preset", () => {
      const merged = ClaimExtractors.mergeWithOverrides("entra", {
        userId: "sub",
        tenantId: "custom_tenant_claim",
      })
      expect(merged.userId).toBe("sub")
      expect(merged.tenantId).toBe("custom_tenant_claim")
    })
  })

  describe("hasEntraGroupOverage", () => {
    test("returns true when _claim_names has groups key", () => {
      const claims = {
        oid: "user-123",
        _claim_names: { groups: "src1" },
        _claim_sources: { src1: { endpoint: "https://graph.microsoft.com/..." } },
      }
      expect(ClaimExtractors.hasEntraGroupOverage(claims)).toBe(true)
    })

    test("returns false when _claim_names is absent", () => {
      const claims = {
        oid: "user-123",
        groups: ["group-1", "group-2"],
      }
      expect(ClaimExtractors.hasEntraGroupOverage(claims)).toBe(false)
    })

    test("returns false when _claim_names exists but without groups", () => {
      const claims = {
        oid: "user-123",
        _claim_names: { other: "src1" },
      }
      expect(ClaimExtractors.hasEntraGroupOverage(claims)).toBe(false)
    })

    test("returns false for empty _claim_names", () => {
      const claims = {
        oid: "user-123",
        _claim_names: {},
      }
      expect(ClaimExtractors.hasEntraGroupOverage(claims)).toBe(false)
    })
  })
})
