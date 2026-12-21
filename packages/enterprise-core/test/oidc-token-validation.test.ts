import { test, expect, describe, beforeEach, afterEach, mock } from "bun:test"
import { UrlValidation as RealUrlValidation } from "@vindcom/platform-core/security/url-validation"

const PUBLIC_TEST_ADDRESS = "93.184.216.34"
const REAL_URL_VALIDATION = { ...RealUrlValidation }

mock.module("@vindcom/platform-core/security/url-validation", () => ({
  UrlValidation: {
    ...REAL_URL_VALIDATION,
    safeFetchPinned: (
      url: string,
      init?: Omit<RequestInit, "redirect">,
      options?: RealUrlValidation.PinnedFetchOptions,
    ) =>
      REAL_URL_VALIDATION.safeFetchPinned(url, init, {
        ...options,
        resolve: async () => [PUBLIC_TEST_ADDRESS],
        transport: async (request) => globalThis.fetch(request.url, { ...request.init, redirect: "manual" }),
      }),
  },
}))

const { OidcToken } = await import("../src/oidc/token-validation")
import type { ValidationConfig, ClaimMapping } from "../src/oidc/types"

function base64url(data: string): string {
  return Buffer.from(data, "utf-8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fakeJwt(header: object, payload: object, signature = "fake-sig"): string {
  return `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}.${signature}`
}

const NOW_SECS = Math.floor(Date.now() / 1000)

const VALID_CLAIMS: OidcToken.Claims = {
  iss: "https://login.example.com",
  sub: "user-123",
  aud: "client-abc",
  exp: NOW_SECS + 3600,
  iat: NOW_SECS - 60,
}

const VALID_CONFIG: ValidationConfig = {
  issuer: "https://login.example.com",
  jwksUri: "https://login.example.com/.well-known/jwks.json",
  clientId: "client-abc",
  clockSkewToleranceSecs: 60,
}

describe("OidcToken", () => {
  beforeEach(() => {
    OidcToken.clearJwksCache()
  })

  afterEach(() => {
    OidcToken.clearJwksCache()
  })

  describe("decodePayload", () => {
    test("decodes a valid JWT payload", () => {
      const token = fakeJwt({ alg: "RS256", kid: "key-1" }, { ...VALID_CLAIMS, oid: "entra-oid" })
      const claims = OidcToken.decodePayload(token)

      expect(claims.iss).toBe("https://login.example.com")
      expect(claims.sub).toBe("user-123")
      expect(claims.aud).toBe("client-abc")
      expect((claims as Record<string, unknown>).oid).toBe("entra-oid")
    })

    test("throws on token with wrong number of parts", () => {
      expect(() => OidcToken.decodePayload("not-a-jwt")).toThrow("Invalid JWT: expected 3 parts")
      expect(() => OidcToken.decodePayload("a.b")).toThrow("Invalid JWT: expected 3 parts")
      expect(() => OidcToken.decodePayload("a.b.c.d")).toThrow("Invalid JWT: expected 3 parts")
    })

    test("throws on invalid base64 payload", () => {
      expect(() => OidcToken.decodePayload("valid.!!!.sig")).toThrow()
    })

    test("preserves extra claims via passthrough", () => {
      const token = fakeJwt({ alg: "RS256" }, { ...VALID_CLAIMS, custom_field: "custom_value", tid: "tenant-123" })
      const claims = OidcToken.decodePayload(token)

      expect((claims as Record<string, unknown>).custom_field).toBe("custom_value")
      expect((claims as Record<string, unknown>).tid).toBe("tenant-123")
    })

    test("handles array audience", () => {
      const token = fakeJwt({ alg: "RS256" }, { ...VALID_CLAIMS, aud: ["client-abc", "api://resource"] })
      const claims = OidcToken.decodePayload(token)

      expect(claims.aud).toEqual(["client-abc", "api://resource"])
    })
  })

  describe("validateClaims", () => {
    test("returns valid for correct claims", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS }, VALID_CONFIG)
      expect(result.valid).toBe(true)
      expect(result.error).toBeUndefined()
    })

    test("rejects expired token", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, exp: NOW_SECS - 3600 }, VALID_CONFIG)
      expect(result.valid).toBe(false)
      expect(result.error).toBe("Token expired")
    })

    test("allows token within clock skew tolerance", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, exp: NOW_SECS - 30 }, VALID_CONFIG)
      expect(result.valid).toBe(true)
    })

    test("rejects token not yet valid (nbf in future)", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, nbf: NOW_SECS + 3600 }, VALID_CONFIG)
      expect(result.valid).toBe(false)
      expect(result.error).toBe("Token not yet valid")
    })

    test("rejects wrong issuer", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, iss: "https://evil.example.com" }, VALID_CONFIG)
      expect(result.valid).toBe(false)
      expect(result.error).toContain("Invalid issuer")
    })

    test("rejects wrong audience (string)", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, aud: "wrong-client" }, VALID_CONFIG)
      expect(result.valid).toBe(false)
      expect(result.error).toContain("Invalid audience")
    })

    test("accepts matching audience from array", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, aud: ["other-client", "client-abc"] }, VALID_CONFIG)
      expect(result.valid).toBe(true)
    })

    test("rejects when no audience matches array", () => {
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, aud: ["wrong-1", "wrong-2"] }, VALID_CONFIG)
      expect(result.valid).toBe(false)
      expect(result.error).toContain("Invalid audience")
    })

    test("tags failures with a stable machine-readable code", () => {
      expect(OidcToken.validateClaims({ ...VALID_CLAIMS, exp: NOW_SECS - 3600 }, VALID_CONFIG).code).toBe(
        "token_expired",
      )
      expect(OidcToken.validateClaims({ ...VALID_CLAIMS, nbf: NOW_SECS + 3600 }, VALID_CONFIG).code).toBe(
        "token_expired",
      )
      expect(OidcToken.validateClaims({ ...VALID_CLAIMS, iss: "https://evil.example.com" }, VALID_CONFIG).code).toBe(
        "token_issuer",
      )
      expect(OidcToken.validateClaims({ ...VALID_CLAIMS, aud: "wrong-client" }, VALID_CONFIG).code).toBe(
        "token_audience",
      )
      expect(OidcToken.validateClaims({ ...VALID_CLAIMS }, VALID_CONFIG).code).toBeUndefined()
    })

    test("verifyAndDecode throws a coded, non-sensitive TokenError on malformed input", async () => {
      await expect(
        OidcToken.verifyAndDecode("not-a-jwt", {
          issuer: VALID_CONFIG.issuer,
          jwksUri: "https://example.com/jwks",
          clientId: VALID_CONFIG.clientId,
        }),
      ).rejects.toMatchObject({ name: "TokenError", code: "token_malformed" })
    })

    test("accepts additional allowed audiences", () => {
      const config: ValidationConfig = {
        ...VALID_CONFIG,
        allowedAudiences: ["client-abc", "api://custom-resource"],
      }
      const result = OidcToken.validateClaims({ ...VALID_CLAIMS, aud: "api://custom-resource" }, config)
      expect(result.valid).toBe(true)
    })

    test("uses default clock skew of 30 seconds when not specified", () => {
      const config: ValidationConfig = {
        issuer: "https://login.example.com",
        jwksUri: "https://login.example.com/.well-known/jwks.json",
        clientId: "client-abc",
      } as ValidationConfig
      const withinSkew = OidcToken.validateClaims({ ...VALID_CLAIMS, exp: NOW_SECS - 20 }, config)
      expect(withinSkew.valid).toBe(true)
      const beyondSkew = OidcToken.validateClaims({ ...VALID_CLAIMS, exp: NOW_SECS - 50 }, config)
      expect(beyondSkew.valid).toBe(false)
    })
  })

  describe("extractClaims", () => {
    const ENTRA_MAPPING: ClaimMapping = {
      userId: "oid",
      email: "email",
      emailFallback: "preferred_username",
      displayName: "name",
      groups: "groups",
      tenantId: "tid",
    }

    const OIDC_MAPPING: ClaimMapping = {
      userId: "sub",
      email: "email",
      displayName: "name",
    }

    test("extracts Entra claims correctly", () => {
      const raw = {
        oid: "user-oid-123",
        email: "user@example.com",
        name: "Test User",
        groups: ["group-1", "group-2"],
        tid: "tenant-abc",
      }

      const result = OidcToken.extractClaims(raw, ENTRA_MAPPING)

      expect(result.userId).toBe("user-oid-123")
      expect(result.email).toBe("user@example.com")
      expect(result.displayName).toBe("Test User")
      expect(result.groups).toEqual(["group-1", "group-2"])
      expect(result.tenantDirectoryId).toBe("tenant-abc")
      expect(result.hasGroupOverage).toBe(false)
      expect(result.raw).toBe(raw)
    })

    test("marks the groups claim complete only when it is present and not cut short", () => {
      const base = { oid: "user-oid-123", tid: "tenant-abc" }
      expect(OidcToken.extractClaims({ ...base, groups: ["group-1"] }, ENTRA_MAPPING).groupsClaimComplete).toBe(true)
      expect(OidcToken.extractClaims({ ...base, groups: [] }, ENTRA_MAPPING).groupsClaimComplete).toBe(true)
      expect(OidcToken.extractClaims(base, ENTRA_MAPPING).groupsClaimComplete).toBe(false)
      expect(OidcToken.extractClaims({ ...base, groups: "group-1" }, ENTRA_MAPPING).groupsClaimComplete).toBe(false)
      const overage = OidcToken.extractClaims(
        { ...base, _claim_names: { groups: "src1" }, _claim_sources: { src1: { endpoint: "https://graph.example" } } },
        ENTRA_MAPPING,
      )
      expect(overage.groups).toEqual([])
      expect(overage.groupsClaimComplete).toBe(false)
      expect(OidcToken.extractClaims({ ...base, hasgroups: true }, ENTRA_MAPPING).groupsClaimComplete).toBe(false)
      expect(
        OidcToken.extractClaims({ ...base, groups: [], hasgroups: "true" }, ENTRA_MAPPING).groupsClaimComplete,
      ).toBe(false)
      expect(OidcToken.extractClaims({ sub: "s", groups: ["g"] }, OIDC_MAPPING).groupsClaimComplete).toBe(false)
    })

    test("uses emailFallback when email is missing", () => {
      const raw = {
        oid: "user-oid-123",
        preferred_username: "fallback@example.com",
        name: "Test User",
        tid: "tenant-abc",
      }

      const result = OidcToken.extractClaims(raw, ENTRA_MAPPING)
      expect(result.email).toBe("fallback@example.com")
    })

    test("extracts generic OIDC claims with sub", () => {
      const raw = {
        sub: "auth0|abc123",
        email: "user@auth0.com",
        name: "Auth0 User",
      }

      const result = OidcToken.extractClaims(raw, OIDC_MAPPING, "fallback-tenant")

      expect(result.userId).toBe("auth0|abc123")
      expect(result.email).toBe("user@auth0.com")
      expect(result.tenantDirectoryId).toBe("fallback-tenant")
      expect(result.groups).toEqual([])
    })

    test("uses fallback tenant ID when no tenant claim in mapping", () => {
      const raw = { sub: "user-1", email: "user@example.com", name: "User" }

      const result = OidcToken.extractClaims(raw, OIDC_MAPPING, "config-tenant-id")
      expect(result.tenantDirectoryId).toBe("config-tenant-id")
    })

    test("uses issuer when no tenant claim mapping and no env fallback (e.g. Google)", () => {
      const raw = {
        sub: "google-sub",
        email: "user@gmail.com",
        name: "User",
        iss: "https://accounts.google.com",
      }

      const result = OidcToken.extractClaims(raw, OIDC_MAPPING)
      expect(result.tenantDirectoryId).toBe("https://accounts.google.com")
    })

    test("uses fallback tenant ID when tenant claim is missing from token", () => {
      const raw = { oid: "user-1", email: "user@example.com", name: "User" }

      const result = OidcToken.extractClaims(raw, ENTRA_MAPPING, "fallback-tid")
      expect(result.tenantDirectoryId).toBe("fallback-tid")
    })

    test("returns empty string for missing fields", () => {
      const raw = {}
      const result = OidcToken.extractClaims(raw, OIDC_MAPPING)

      expect(result.userId).toBe("")
      expect(result.email).toBe("")
      expect(result.displayName).toBe("")
      expect(result.tenantDirectoryId).toBe("")
    })

    test("detects Entra group overage", () => {
      const raw = {
        oid: "user-oid",
        email: "user@example.com",
        name: "User",
        tid: "tenant",
        _claim_names: { groups: "src1" },
        _claim_sources: { src1: { endpoint: "https://graph.microsoft.com/..." } },
      }

      const result = OidcToken.extractClaims(raw, ENTRA_MAPPING)
      expect(result.hasGroupOverage).toBe(true)
      expect(result.groups).toEqual([])
    })

    test("filters non-string values from groups array", () => {
      const raw = {
        sub: "user-1",
        email: "user@example.com",
        name: "User",
        groups: ["valid-group", 123, null, "another-group", undefined],
      }

      const mapping: ClaimMapping = { ...OIDC_MAPPING, groups: "groups" }
      const result = OidcToken.extractClaims(raw, mapping)
      expect(result.groups).toEqual(["valid-group", "another-group"])
    })

    test("handles non-array groups value gracefully", () => {
      const raw = {
        sub: "user-1",
        email: "user@example.com",
        name: "User",
        groups: "not-an-array",
      }

      const mapping: ClaimMapping = { ...OIDC_MAPPING, groups: "groups" }
      const result = OidcToken.extractClaims(raw, mapping)
      expect(result.groups).toEqual([])
    })
  })

  describe("fetchJwks", () => {
    let originalFetch: typeof globalThis.fetch

    beforeEach(() => {
      originalFetch = globalThis.fetch
    })

    afterEach(() => {
      globalThis.fetch = originalFetch
    })

    test("fetches and returns JWKS keys", async () => {
      const mockKeys = [{ kid: "key-1", kty: "RSA", use: "sig", n: "abc", e: "AQAB" }]
      globalThis.fetch = async () => new Response(JSON.stringify({ keys: mockKeys }), { status: 200 })

      const keys = await OidcToken.fetchJwks("https://example.com/.well-known/jwks.json")
      expect(keys).toEqual(mockKeys)
    })

    test("caches JWKS keys on subsequent calls", async () => {
      let fetchCount = 0
      const mockKeys = [{ kid: "key-1", kty: "RSA", use: "sig", n: "abc", e: "AQAB" }]
      globalThis.fetch = async () => {
        fetchCount++
        return new Response(JSON.stringify({ keys: mockKeys }), { status: 200 })
      }

      await OidcToken.fetchJwks("https://example.com/.well-known/jwks.json")
      await OidcToken.fetchJwks("https://example.com/.well-known/jwks.json")

      expect(fetchCount).toBe(1)
    })

    test("never follows a redirect for key material", async () => {
      let requests = 0
      globalThis.fetch = async () => {
        requests++
        return new Response(null, { status: 302, headers: { location: "https://elsewhere.example.com/jwks.json" } })
      }

      await expect(OidcToken.fetchJwks("https://redirecting.example.com/jwks.json")).rejects.toThrow()
      expect(requests).toBe(1)
    })

    test("throws on non-OK response", async () => {
      globalThis.fetch = async () => new Response("Internal Server Error", { status: 500 })

      await expect(OidcToken.fetchJwks("https://example.com/.well-known/jwks.json")).rejects.toThrow(
        "JWKS fetch failed with status 500",
      )
    })
  })
})
