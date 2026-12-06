import { test, expect, describe, beforeEach, afterEach, mock, setSystemTime } from "bun:test"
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

const { OidcDiscovery } = await import("../src/oidc/discovery")
import type { DiscoveryDocument } from "../src/oidc/types"

const MOCK_DISCOVERY_URL = "https://login.example.com/.well-known/openid-configuration"
const MOCK_BASE_URL = "https://login.example.com"

const MOCK_DISCOVERY_DOC: DiscoveryDocument = {
  issuer: "https://login.example.com",
  authorization_endpoint: "https://login.example.com/authorize",
  token_endpoint: "https://login.example.com/token",
  jwks_uri: "https://login.example.com/.well-known/jwks.json",
  scopes_supported: ["openid", "profile", "email"],
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  device_authorization_endpoint: "https://login.example.com/devicecode",
  end_session_endpoint: "https://login.example.com/logout",
}

const MOCK_DISCOVERY_MINIMAL: DiscoveryDocument = {
  issuer: "https://login.example.com",
  authorization_endpoint: "https://login.example.com/authorize",
  token_endpoint: "https://login.example.com/token",
  jwks_uri: "https://login.example.com/.well-known/jwks.json",
}

describe("OidcDiscovery", () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
    OidcDiscovery.clearCache()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    OidcDiscovery.clearCache()
  })

  describe("fetch", () => {
    test("fetches and parses a valid discovery document", async () => {
      globalThis.fetch = async () => new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })

      const doc = await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)

      expect(doc.issuer).toBe("https://login.example.com")
      expect(doc.authorization_endpoint).toBe("https://login.example.com/authorize")
      expect(doc.token_endpoint).toBe("https://login.example.com/token")
      expect(doc.jwks_uri).toBe("https://login.example.com/.well-known/jwks.json")
      expect(doc.device_authorization_endpoint).toBe("https://login.example.com/devicecode")
      expect(doc.end_session_endpoint).toBe("https://login.example.com/logout")
    })

    test("appends .well-known path when not present in URL", async () => {
      let requestedUrl = ""
      globalThis.fetch = async (input: string | URL | Request) => {
        requestedUrl = typeof input === "string" ? input : input.toString()
        return new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }

      await OidcDiscovery.fetch(MOCK_BASE_URL)
      expect(requestedUrl).toBe("https://login.example.com/.well-known/openid-configuration")
    })

    test("does not double-append .well-known path", async () => {
      let requestedUrl = ""
      globalThis.fetch = async (input: string | URL | Request) => {
        requestedUrl = typeof input === "string" ? input : input.toString()
        return new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }

      await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      expect(requestedUrl).toBe(MOCK_DISCOVERY_URL)
    })

    test("strips trailing slashes before appending .well-known", async () => {
      let requestedUrl = ""
      globalThis.fetch = async (input: string | URL | Request) => {
        requestedUrl = typeof input === "string" ? input : input.toString()
        return new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }

      await OidcDiscovery.fetch("https://login.example.com///")
      expect(requestedUrl).toBe("https://login.example.com/.well-known/openid-configuration")
    })

    test("returns cached document on subsequent calls", async () => {
      let fetchCount = 0
      globalThis.fetch = async () => {
        fetchCount++
        return new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }

      await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)

      expect(fetchCount).toBe(1)
    })

    test("caches per URL independently", async () => {
      let fetchCount = 0
      globalThis.fetch = async (input: string | URL | Request) => {
        fetchCount++
        const origin = new URL(typeof input === "string" ? input : input.toString()).origin
        return new Response(JSON.stringify({ ...MOCK_DISCOVERY_DOC, issuer: origin }), { status: 200 })
      }

      await OidcDiscovery.fetch("https://provider-a.com/.well-known/openid-configuration")
      await OidcDiscovery.fetch("https://provider-b.com/.well-known/openid-configuration")

      expect(fetchCount).toBe(2)
    })

    test("throws on non-OK response", async () => {
      globalThis.fetch = async () => new Response("Not Found", { status: 404 })

      await expect(OidcDiscovery.fetch(MOCK_DISCOVERY_URL)).rejects.toThrow("OIDC discovery failed")
    })

    test("throws a typed HTTP error carrying only the numeric status", async () => {
      globalThis.fetch = async () => new Response("upstream body with secrets", { status: 503 })

      const failure = await OidcDiscovery.fetch(MOCK_DISCOVERY_URL).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(OidcDiscovery.DiscoveryHttpError)
      expect(failure).toMatchObject({ name: "OidcDiscoveryHttpError", status: 503 })
      expect(String(failure)).not.toContain("upstream body")
    })

    test("throws on invalid discovery document (missing required fields)", async () => {
      globalThis.fetch = async () => new Response(JSON.stringify({ issuer: "https://example.com" }), { status: 200 })

      await expect(OidcDiscovery.fetch(MOCK_DISCOVERY_URL)).rejects.toThrow()
    })

    test("parses minimal discovery document", async () => {
      globalThis.fetch = async () => new Response(JSON.stringify(MOCK_DISCOVERY_MINIMAL), { status: 200 })

      const doc = await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)

      expect(doc.issuer).toBe("https://login.example.com")
      expect(doc.device_authorization_endpoint).toBeUndefined()
      expect(doc.end_session_endpoint).toBeUndefined()
    })

    test("preserves extra fields via passthrough", async () => {
      const extendedDoc = {
        ...MOCK_DISCOVERY_DOC,
        custom_endpoint: "https://login.example.com/custom",
      }
      globalThis.fetch = async () => new Response(JSON.stringify(extendedDoc), { status: 200 })

      const doc = await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      expect((doc as Record<string, unknown>).custom_endpoint).toBe("https://login.example.com/custom")
    })
  })

  describe("issuer binding", () => {
    test("refuses a document whose issuer is not the one it was fetched for", async () => {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ ...MOCK_DISCOVERY_DOC, issuer: "https://idp.attacker.example.com" }), {
          status: 200,
        })

      const failure = await OidcDiscovery.fetch(MOCK_DISCOVERY_URL).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(OidcDiscovery.DiscoveryRejectedError)
      expect(failure).toMatchObject({ name: "OidcDiscoveryRejectedError", reason: "issuer_mismatch" })
    })

    test("refuses a document for a sibling path on the same host", async () => {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ ...MOCK_DISCOVERY_DOC, issuer: "https://login.example.com/other" }), {
          status: 200,
        })

      await expect(OidcDiscovery.fetch(MOCK_DISCOVERY_URL)).rejects.toMatchObject({ reason: "issuer_mismatch" })
    })

    test("accepts an issuer written with a trailing slash", async () => {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ ...MOCK_DISCOVERY_DOC, issuer: "https://login.example.com/" }), { status: 200 })

      const doc = await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      expect(doc.issuer).toBe("https://login.example.com/")
    })

    test("refuses a multi-tenant templated issuer", async () => {
      const common = "https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration"
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({ ...MOCK_DISCOVERY_DOC, issuer: "https://login.microsoftonline.com/{tenantid}/v2.0" }),
          { status: 200 },
        )

      await expect(OidcDiscovery.fetch(common)).rejects.toMatchObject({ reason: "templated_issuer" })
    })
  })

  describe("bounded fetch", () => {
    test("refuses a document larger than the size cap", async () => {
      const padded = { ...MOCK_DISCOVERY_DOC, padding: "x".repeat(OidcDiscovery.MAX_DOCUMENT_BYTES) }
      globalThis.fetch = async () => new Response(JSON.stringify(padded), { status: 200 })

      await expect(OidcDiscovery.fetch(MOCK_DISCOVERY_URL)).rejects.toMatchObject({ reason: "document_too_large" })
    })

    test("never follows a redirect", async () => {
      let requests = 0
      globalThis.fetch = async () => {
        requests++
        return new Response(null, {
          status: 302,
          headers: { location: "https://elsewhere.example.com/.well-known/openid-configuration" },
        })
      }

      await expect(OidcDiscovery.fetch(MOCK_DISCOVERY_URL)).rejects.toThrow()
      expect(requests).toBe(1)
    })

    test("does not cache a failure", async () => {
      let fetchCount = 0
      globalThis.fetch = async () => {
        fetchCount++
        return fetchCount === 1
          ? new Response("unavailable", { status: 503 })
          : new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }

      await expect(OidcDiscovery.fetch(MOCK_DISCOVERY_URL)).rejects.toThrow()
      const doc = await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      expect(doc.issuer).toBe(MOCK_DISCOVERY_DOC.issuer)
      expect(fetchCount).toBe(2)
    })

    test("shares one in-flight fetch between concurrent callers", async () => {
      let fetchCount = 0
      globalThis.fetch = async () => {
        fetchCount++
        return new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }

      await Promise.all([OidcDiscovery.fetch(MOCK_DISCOVERY_URL), OidcDiscovery.fetch(MOCK_DISCOVERY_URL)])
      expect(fetchCount).toBe(1)
    })

    test("re-fetches once the cache entry is older than its TTL", async () => {
      let fetchCount = 0
      globalThis.fetch = async () => {
        fetchCount++
        return new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }
      const start = new Date("2026-01-01T00:00:00Z")
      setSystemTime(start)
      try {
        await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
        setSystemTime(new Date(start.getTime() + OidcDiscovery.CACHE_TTL_MS + 1))
        await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      } finally {
        setSystemTime()
      }
      expect(fetchCount).toBe(2)
    })
  })

  describe("supportsLogout", () => {
    test("returns true when end_session_endpoint is present", () => {
      expect(OidcDiscovery.supportsLogout(MOCK_DISCOVERY_DOC)).toBe(true)
    })

    test("returns false when end_session_endpoint is absent", () => {
      expect(OidcDiscovery.supportsLogout(MOCK_DISCOVERY_MINIMAL)).toBe(false)
    })
  })

  describe("clearCache", () => {
    test("forces re-fetch after clearing cache", async () => {
      let fetchCount = 0
      globalThis.fetch = async () => {
        fetchCount++
        return new Response(JSON.stringify(MOCK_DISCOVERY_DOC), { status: 200 })
      }

      await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      expect(fetchCount).toBe(1)

      OidcDiscovery.clearCache()
      await OidcDiscovery.fetch(MOCK_DISCOVERY_URL)
      expect(fetchCount).toBe(2)
    })
  })
})
