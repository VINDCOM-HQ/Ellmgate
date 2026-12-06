import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import {
  OIDC_DISCOVERY_HTTP_ERROR_NAME,
  OIDC_LOGIN_ERROR_CODES,
  OIDC_LOGIN_ERROR_NAME,
  type OidcLoginErrorCode,
} from "@vindcom/enterprise-core/auth/oidc-error-codes"
import { OidcDiscovery } from "@vindcom/enterprise-core/oidc/discovery"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"

let denyStatus: 401 | 403 | null = null
let failure: unknown = null
const realEnterpriseLoader = await import("#lib/server/enterprise-loader.ts")

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (denyStatus) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(denyStatus, denyStatus === 401 ? "Unauthorized" : "Forbidden")
    }
    return { tenantId: "t", userId: "u" }
  },
}))
let ssoLicensed = true
mock.module("#lib/server/identity-provider-licence.ts", () => ({
  IDENTITY_PROVIDER_FEATURE: "oidcSso",
  deploymentLicensesIdentityProvider: async () => ssoLicensed,
  requireIdentityProviderLicence: async () => {
    if (!ssoLicensed) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(403, "This feature requires an Enterprise license.")
    }
  },
}))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...realEnterpriseLoader,
  loadEnterpriseOidcLogin: async () => ({
    getAuthorizeConfig: async () => {
      if (failure !== null) throw failure
      return { authorizationEndpoint: "https://idp.example/authorize" }
    },
  }),
}))
mock.module("#lib/server/application-log-sink.ts", () => ({
  enqueueApplicationLog: () => {},
  drainApplicationLogs: async () => true,
}))
mock.module("#lib/server/rotating-log-file.ts", () => ({
  RotatingLogFile: class {
    async write() {}
  },
}))

const { POST } = await import("./+server")
const { logger, runWithRequestContext } = await import("#lib/server/server-logger.ts")

const REQUEST_ID = "7d3f1a2b-4c5d-4e6f-8a9b-0c1d2e3f4a5b"
const SECRET_URL = credentialUrl({
  scheme: "https",
  user: "admin",
  password: "hunter2",
  host: "idp.internal.corp",
  port: 8443,
  path: "/realms/x",
})

class OidcLoginError extends Error {
  readonly status: number
  readonly code?: OidcLoginErrorCode
  constructor(status: number, message: string, code?: OidcLoginErrorCode) {
    super(message)
    this.status = status
    this.code = code
    this.name = OIDC_LOGIN_ERROR_NAME
  }
}
const { DiscoveryHttpError, DiscoveryRejectedError } = OidcDiscovery
const { OutboundUrlError } = UrlValidation

function networkFailure(code: string): TypeError {
  return new TypeError(`fetch failed for ${SECRET_URL}`, {
    cause: Object.assign(new Error(`${code} idp.internal.corp /srv/app/node_modules/undici/lib/core.js`), {
      code,
      hostname: "idp.internal.corp",
    }),
  })
}

let warnSpy: ReturnType<typeof spyOn>
let warnings: { message: string; context?: Record<string, unknown> }[] = []

beforeEach(() => {
  denyStatus = null
  failure = null
  ssoLicensed = true
  warnings = []
  warnSpy = spyOn(logger, "warn").mockImplementation((message: string, context?: Record<string, unknown>) => {
    warnings.push({ message, context })
  })
})

afterEach(() => {
  warnSpy.mockRestore()
})

async function runTest(): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const request = new Request("https://console.example/api/v1/identity-provider/connection-tests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "keycloak", adminClientId: "admin-app", discoveryUrl: "https://idp.example" }),
  })
  const response = await runWithRequestContext(REQUEST_ID, () =>
    POST({ request } as unknown as Parameters<typeof POST>[0]),
  )
  const text = await response.text()
  return { status: response.status, body: JSON.parse(text) as Record<string, unknown>, text }
}

describe("POST /api/v1/identity-provider/connection-tests", () => {
  it("rejects unauthenticated callers with 401 and non-admins with 403 before probing", async () => {
    failure = new Error("must not be reached")
    denyStatus = 401
    expect((await runTest()).status).toBe(401)
    denyStatus = 403
    expect((await runTest()).status).toBe(403)
    expect(warnings).toEqual([])
  })

  it("refuses the connectivity probe with the Enterprise 403 without the oidcSso licence", async () => {
    failure = new Error("must not be reached")
    ssoLicensed = false
    const { status, body } = await runTest()
    expect(status).toBe(403)
    expect(body).toMatchObject({ error: { message: "This feature requires an Enterprise license." } })
    expect(warnings).toEqual([])
  })

  it("rejects an invalid body with 400", async () => {
    const request = new Request("https://console.example/api/v1/identity-provider/connection-tests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "not-a-provider", adminClientId: "" }),
    })
    const response = await POST({ request } as unknown as Parameters<typeof POST>[0])
    expect(response.status).toBe(400)
  })

  it("returns the authorization endpoint on success", async () => {
    const { body } = await runTest()
    expect(body).toEqual({ data: { ok: true, authorizationEndpoint: "https://idp.example/authorize" } })
  })

  const cases: [string, () => unknown, string, Record<string, unknown>?][] = [
    [
      "provider not configured",
      () => new OidcLoginError(500, "SSO provider is not configured", OIDC_LOGIN_ERROR_CODES.providerNotConfigured),
      "provider_not_configured",
    ],
    ["invalid url", () => new OutboundUrlError("invalid_url"), "invalid_url"],
    ["plain http", () => new OutboundUrlError("https_required"), "https_required"],
    ["metadata host", () => new OutboundUrlError("internal_host"), "blocked_target"],
    ["private IPv4 range", () => new OutboundUrlError("private_ipv4"), "blocked_target"],
    ["private IPv6 range", () => new OutboundUrlError("private_ipv6"), "blocked_target"],
    ["redirect loop", () => new OutboundUrlError("too_many_redirects"), "too_many_redirects"],
    ["redirect failure", () => new OutboundUrlError("redirect_failed"), "too_many_redirects"],
    [
      "an untyped copy of a validation message",
      () => new Error(UrlValidation.OUTBOUND_URL_ERROR_MESSAGES.https_required),
      "unknown",
    ],
    ["a login error without the provider code", () => new OidcLoginError(500, "boom"), "unknown"],
    [
      "an OutboundUrlError from a second bundled copy of platform-core",
      () => Object.assign(new Error("copy"), { name: "OutboundUrlError", reason: "private_ipv4" }),
      "blocked_target",
    ],
    [
      "a foreign OutboundUrlError with an unknown reason",
      () => Object.assign(new Error("copy"), { name: "OutboundUrlError", reason: "toString" }),
      "unknown",
    ],
    ["timeout", () => new DOMException("The operation timed out.", "TimeoutError"), "timeout"],
    ["dns", () => networkFailure("ENOTFOUND"), "dns_failure"],
    ["refused", () => networkFailure("ECONNREFUSED"), "connection_refused"],
    [
      "refused (bun)",
      () => Object.assign(new Error(`Unable to connect ${SECRET_URL}`), { code: "ConnectionRefused" }),
      "connection_refused",
    ],
    ["reset", () => networkFailure("ECONNRESET"), "discovery_unreachable"],
    ["expired certificate", () => networkFailure("CERT_HAS_EXPIRED"), "tls_error"],
    ["hostname mismatch", () => networkFailure("ERR_TLS_CERT_ALTNAME_INVALID"), "tls_error"],
    ["http status", () => new DiscoveryHttpError(503), "http_status", { status: 503 }],
    [
      "an issuer that is not the discovery URL's",
      () => new DiscoveryRejectedError("issuer_mismatch"),
      "invalid_issuer",
    ],
    ["a templated issuer", () => new DiscoveryRejectedError("templated_issuer"), "invalid_issuer"],
    [
      "an oversized discovery document",
      () => new DiscoveryRejectedError("document_too_large"),
      "invalid_discovery_document",
    ],
    [
      "a rejection from a second bundled copy of enterprise-core",
      () => Object.assign(new Error("copy"), { name: "OidcDiscoveryRejectedError", reason: "issuer_mismatch" }),
      "invalid_issuer",
    ],
    ["not json", () => new SyntaxError(`Unexpected token < in JSON at ${SECRET_URL}`), "invalid_discovery_document"],
    [
      "bad issuer",
      () =>
        Object.assign(new Error(SECRET_URL), { name: "ZodError", issues: [{ path: ["issuer"], message: SECRET_URL }] }),
      "invalid_issuer",
    ],
    [
      "missing endpoint",
      () =>
        Object.assign(new Error("x"), {
          name: "ZodError",
          issues: [{ path: ["token_endpoint"], message: "Required" }],
        }),
      "invalid_discovery_document",
    ],
    ["anything else", () => new Error(`kaboom ${SECRET_URL} at /srv/app/build/server/index.js`), "unknown"],
    ["non-error throwable", () => ({ detail: SECRET_URL }), "unknown"],
  ]

  for (const [label, makeFailure, code, extra] of cases) {
    it(`maps ${label} to ${code} without echoing raw error text`, async () => {
      failure = makeFailure()
      const { status, body, text } = await runTest()
      expect(status).toBe(200)
      expect(body).toEqual({
        data: { ok: false, code, message: expect.any(String), requestId: REQUEST_ID, ...(extra ?? {}) },
      })
      for (const leaked of [
        "hunter2",
        "admin:",
        "idp.internal.corp",
        "/srv/app",
        "undici",
        "8443",
        "Unexpected token",
      ]) {
        expect(text).not.toContain(leaked)
      }
      expect(warnings).toHaveLength(1)
      expect(warnings[0]?.context).toMatchObject({ code })
      expect(warnings[0]?.context?.error).toBe(failure)
    })
  }

  it("only reports a numeric status inside the HTTP range", async () => {
    failure = Object.assign(new Error("x"), { name: OIDC_DISCOVERY_HTTP_ERROR_NAME, status: "503; drop" })
    const { body } = await runTest()
    expect(body).toMatchObject({ data: { ok: false, code: "unknown" } })
    expect(JSON.stringify(body)).not.toContain("drop")
  })
})
