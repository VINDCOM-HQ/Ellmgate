import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { isUuidV7 } from "@vindcom/platform-core/http/request-id"
import {
  VALID_CSRF,
  VALID_SESSION_ID,
  buildRateLimitKey,
  handle,
  handleError,
  hookState,
  htmlResolve,
  isGuardedPath,
  loggedCalls,
  makeEvent,
  requiresCsrfCheck,
  resolveRequestId,
  runHandle,
  withValidSession,
} from "./hooks.server.test-support"

describe("isGuardedPath", () => {
  test("keeps covering everything it covered before (no regression)", () => {
    expect(isGuardedPath("/api/v1/device/config")).toBe(true)
    expect(isGuardedPath("/api/v1/browser-sessions")).toBe(true)
    expect(isGuardedPath("/health")).toBe(true)
    expect(isGuardedPath("/ready")).toBe(true)
  })

  test("does not guard paths it never covered before", () => {
    expect(isGuardedPath("/login")).toBe(false)
    expect(isGuardedPath("/")).toBe(false)
    expect(isGuardedPath("/healthy")).toBe(false)
    expect(isGuardedPath("/readyz")).toBe(false)
  })

  test("now also covers /mcp/ paths", () => {
    expect(isGuardedPath("/mcp/tools/call")).toBe(true)
    expect(isGuardedPath("/mcp/manifest")).toBe(true)
  })

  test("does not over-match lookalikes of /mcp/", () => {
    expect(isGuardedPath("/mcp-servers")).toBe(false)
    expect(isGuardedPath("/mcp")).toBe(false)
  })
})

describe("buildRateLimitKey", () => {
  test("two different sessions behind the same IP get separate buckets", () => {
    const keyA = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: "session-alpha",
      bearerToken: null,
      clientIp: "203.0.113.5",
    })
    const keyB = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: "session-beta",
      bearerToken: null,
      clientIp: "203.0.113.5",
    })

    expect(keyA).not.toBe(keyB)
    expect(keyA).toContain("session-alpha")
    expect(keyB).toContain("session-beta")
  })

  test("the same session reuses the same bucket across requests", () => {
    const input = {
      limiterName: "api",
      sessionCookieValue: "session-alpha",
      bearerToken: null,
      clientIp: "203.0.113.5",
    }
    expect(buildRateLimitKey(input)).toBe(buildRateLimitKey({ ...input }))
  })

  test("a bearer token contributes a fingerprint to the key, never the raw token", () => {
    const key = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: undefined,
      bearerToken: "super-secret-jwt-token-value-0123456789",
      clientIp: "203.0.113.9",
    })

    expect(key).not.toContain("super-secret-jwt-token-value")
    expect(key).toMatch(/^api:b:[0-9a-f]{12}:203\.0\.113\.9$/)
  })

  test("two different bearer tokens behind the same IP get separate buckets", () => {
    const keyA = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: undefined,
      bearerToken: "token-one-0123456789abcdef",
      clientIp: "203.0.113.9",
    })
    const keyB = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: undefined,
      bearerToken: "token-two-0123456789abcdef",
      clientIp: "203.0.113.9",
    })

    expect(keyA).not.toBe(keyB)
  })

  test("anonymous requests fall back to an IP-scoped bucket, not a global one", () => {
    const key = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: undefined,
      bearerToken: null,
      clientIp: "203.0.113.20",
    })

    expect(key).toBe("api:a:anon:203.0.113.20")
  })

  test("session takes precedence over a simultaneously present bearer token", () => {
    const key = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: "session-alpha",
      bearerToken: "some-token-0123456789",
      clientIp: "203.0.113.9",
    })

    expect(key).toBe("api:s:session-alpha:203.0.113.9")
  })

  test("bearer tokens that share a JWT header still get separate buckets", () => {
    const sharedHeader = "eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9"
    const keyA = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: undefined,
      bearerToken: `${sharedHeader}.eyJzdWIiOiJhbGljZSJ9.signature-alpha`,
      clientIp: "203.0.113.9",
    })
    const keyB = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: undefined,
      bearerToken: `${sharedHeader}.eyJzdWIiOiJib2IifQ.signature-bravo`,
      clientIp: "203.0.113.9",
    })

    expect(keyA).not.toBe(keyB)
    expect(keyA).not.toContain(sharedHeader.slice(0, 12))
    expect(keyB).not.toContain("signature-bravo")
  })

  test("the bearer fingerprint is a SHA-256 digest of the whole token", () => {
    const token = `${"h".repeat(40)}.payload.signature`
    const key = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: undefined,
      bearerToken: token,
      clientIp: "ip",
    })
    const digest = createHash("sha256").update(token).digest("hex")
    expect(key.startsWith(`api:b:${digest.slice(0, 12)}:`)).toBe(true)
  })

  test("different limiters never share a bucket for the same principal/IP", () => {
    const keyApi = buildRateLimitKey({
      limiterName: "api",
      sessionCookieValue: "session-alpha",
      bearerToken: null,
      clientIp: "203.0.113.5",
    })
    const keyHeartbeat = buildRateLimitKey({
      limiterName: "hb",
      sessionCookieValue: "session-alpha",
      bearerToken: null,
      clientIp: "203.0.113.5",
    })

    expect(keyApi).not.toBe(keyHeartbeat)
  })
})

describe("handleError", () => {
  const requestId = "7d3f1a2b-4c5d-4e6f-8a9b-0c1d2e3f4a5b"
  type HandleErrorInput = Parameters<typeof handleError>[0]

  function errorEvent(locals: { requestId?: string }, routeId: string | null = "/api/v1/enrollments") {
    return {
      route: { id: routeId },
      url: new URL("http://localhost/api/v1/enrollments/admin@example.invalid"),
      request: new Request("http://localhost/api/v1/enrollments", { method: "POST" }),
      locals,
    } as unknown as HandleErrorInput["event"]
  }

  function unknownError(error: unknown, locals: { requestId?: string }): HandleErrorInput {
    return { kind: "unknown", error, event: errorEvent(locals) }
  }

  function appError(status: number, message: string, locals: { requestId?: string }): HandleErrorInput {
    return { kind: "app", error: { status, message }, event: errorEvent(locals) }
  }

  function frameworkError(status: number, message: string, locals: { requestId?: string }): HandleErrorInput {
    return { kind: "framework", error: { status, message }, event: errorEvent(locals, null) }
  }

  test("returns only the request id for an unexpected error, so the client keeps the generic 500 message", async () => {
    const failure = new Error("Failed query: insert into x values ($1)\nparams: admin@example.invalid")
    expect(await handleError(unknownError(failure, { requestId }))).toEqual({ requestId })
  })

  test("logs an unexpected error at error with the route template, not the raw path", async () => {
    loggedCalls.length = 0
    const failure = new Error("boom")
    await handleError(unknownError(failure, { requestId }))
    expect(loggedCalls).toHaveLength(1)
    const call = loggedCalls[0]
    expect(call?.level).toBe("error")
    expect(call?.context.error).toBe(failure)
    expect(call?.context.status).toBe(500)
    expect(call?.context.kind).toBe("unknown")
    expect(call?.context.route).toBe("/api/v1/enrollments")
    expect(call?.context.requestId).toBe(requestId)
    expect(call?.context.stack).toBeUndefined()
    expect(JSON.stringify(call?.context)).not.toContain("admin@example.invalid")
  })

  test("keeps an expected 4xx error's status and message and logs it at info without the error body", async () => {
    loggedCalls.length = 0
    const body = await handleError(appError(403, "Forbidden", { requestId }))
    expect(body).toEqual({ requestId })
    expect(loggedCalls.map((call) => call.level)).toEqual(["info"])
    const context = loggedCalls[0]?.context ?? {}
    expect(context.status).toBe(403)
    expect(context.kind).toBe("app")
    expect(context.error).toBeUndefined()
    expect(JSON.stringify(context)).not.toContain("admin@example.invalid")
  })

  test("logs an expected 5xx error at error", async () => {
    loggedCalls.length = 0
    await handleError(appError(503, "Service unavailable", { requestId }))
    expect(loggedCalls.map((call) => call.level)).toEqual(["error"])
    expect(loggedCalls[0]?.context.status).toBe(503)
  })

  test("logs framework 404s for unmatched paths at debug so scanners do not flood the log", async () => {
    loggedCalls.length = 0
    await handleError(frameworkError(404, "Not Found", { requestId }))
    expect(loggedCalls.map((call) => call.level)).toEqual(["debug"])
    expect(loggedCalls[0]?.context.route).toBe("unmatched")
  })

  test("returns nothing when the request never received an id, keeping Kit's defaults", async () => {
    expect(await handleError(unknownError(new Error("x"), {}))).toBeUndefined()
    expect(await handleError(appError(404, "Missing", {}))).toBeUndefined()
  })
})

describe("resolveRequestId", () => {
  const clientId = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"

  test("adopts the originator's request id unchanged", () => {
    expect(resolveRequestId(new Request("http://localhost/", { headers: { "x-request-id": clientId } }))).toBe(clientId)
  })

  test("mints a UUIDv7 when the request carries none or a malformed one", () => {
    for (const hostile of ["not-a-uuid", `${clientId} X-Forged: 1`, "x".repeat(500)]) {
      const id = resolveRequestId(new Request("http://localhost/", { headers: { "x-request-id": hostile } }))
      expect(id).not.toBe(hostile)
      expect(isUuidV7(id)).toBe(true)
    }
    expect(isUuidV7(resolveRequestId(new Request("http://localhost/")))).toBe(true)
  })
})

describe("requiresCsrfCheck", () => {
  test("cookie-session mutations of the identity provider connectivity test require the CSRF double submit", () => {
    expect(requiresCsrfCheck("/api/v1/identity-provider/connection-tests", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/identity-provider/connection-tests", "post")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/identity-provider", "PUT")).toBe(true)
  })

  test("reads, status probes, auth exchange and the SPA OAuth proxy stay exempt as before", () => {
    expect(requiresCsrfCheck("/api/v1/identity-provider", "GET")).toBe(false)
    expect(requiresCsrfCheck("/api/v1/identity-provider/connection-tests", "OPTIONS")).toBe(false)
    expect(requiresCsrfCheck("/health", "POST")).toBe(false)
    expect(requiresCsrfCheck("/api/v1/browser-sessions", "POST")).toBe(false)
    expect(requiresCsrfCheck("/api/oidc/webui/token", "POST")).toBe(false)
    expect(requiresCsrfCheck("/login", "POST")).toBe(false)
  })

  test("only the pre-session browser sign-in endpoints are exempt, by exact path", () => {
    for (const [path, method] of [
      ["/api/v1/browser-sessions", "POST"],
      ["/api/v1/setup", "POST"],
      ["/api/v1/browser-sessions/current", "DELETE"],
      ["/api/v1/browser-sessions/current/refreshes", "POST"],
      ["/api/oidc/webui/token", "POST"],
    ] as const) {
      expect(requiresCsrfCheck(path, method)).toBe(false)
    }
    expect(requiresCsrfCheck("/api/oidc/webui/token/other", "POST")).toBe(true)
  })

  test("the password change and any other path in the family go through the double-submit gate", () => {
    expect(requiresCsrfCheck("/api/v1/me/password", "PUT")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/browser-sessions/anything-new", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/browser-sessions/current/extra", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/browser-sessionsx", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/browser-sessions/", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/setupx", "POST")).toBe(true)
  })

  test("the retired unversioned sign-in family is no longer exempt", () => {
    for (const path of [
      "/api/auth/local",
      "/api/auth/setup",
      "/api/auth/token",
      "/api/auth/logout",
      "/api/auth/refresh",
    ]) {
      expect(requiresCsrfCheck(path, "POST")).toBe(true)
    }
  })
})

describe("handle: CSRF double-submit on cookie-session mutations", () => {
  test("missing CSRF header is rejected with 403 before the route runs", async () => {
    withValidSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models", method: "POST", cookies: { __session: VALID_SESSION_ID } }),
      resolve,
    )
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { message: "CSRF token required" } })
    expect(resolve.calls).toBe(0)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  test("mismatched CSRF header is rejected with 403", async () => {
    withValidSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({
        path: "/api/v1/models",
        method: "POST",
        cookies: { __session: VALID_SESSION_ID },
        headers: { "x-csrf-token": "attacker-guess" },
      }),
      resolve,
    )
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { message: "CSRF validation failed" } })
    expect(resolve.calls).toBe(0)
  })

  test("matching CSRF header reaches the route", async () => {
    withValidSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({
        path: "/api/v1/models",
        method: "POST",
        cookies: { __session: VALID_SESSION_ID },
        headers: { "x-csrf-token": VALID_CSRF },
      }),
      resolve,
    )
    expect(response.status).toBe(200)
    expect(resolve.calls).toBe(1)
  })

  test("an unknown session on a mutation is rejected with 401", async () => {
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({
        path: "/api/v1/models",
        method: "DELETE",
        cookies: { __session: "u".repeat(43) },
        headers: { "x-csrf-token": VALID_CSRF },
      }),
      resolve,
    )
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { message: "Session expired" } })
    expect(resolve.calls).toBe(0)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })
})

describe("handle: security headers", () => {
  test("baseline security headers are set on every resolved response", async () => {
    const response = await runHandle(makeEvent({ path: "/login" }))
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff")
    expect(response.headers.get("X-Frame-Options")).toBe("DENY")
    expect(response.headers.get("X-XSS-Protection")).toBe("0")
    expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin")
    expect(response.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()")
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/)
  })

  test("HSTS is sent only when cookies are secure (HTTPS deployments)", async () => {
    hookState.secureCookies = false
    const plain = await runHandle(makeEvent({ path: "/login" }))
    expect(plain.headers.get("Strict-Transport-Security")).toBeNull()

    hookState.secureCookies = true
    try {
      const secure = await runHandle(makeEvent({ path: "/login" }))
      expect(secure.headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains; preload")
    } finally {
      hookState.secureCookies = false
    }
  })

  test("two Set-Cookie headers from resolve survive the response re-wrap", async () => {
    const headers = new Headers({ "Content-Type": "text/html" })
    headers.append("Set-Cookie", "__session=abc; Path=/; HttpOnly")
    headers.append("Set-Cookie", "__csrf=def; Path=/")
    const response = await runHandle(makeEvent({ path: "/login" }), htmlResolve({ headers }))
    expect(response.headers.getSetCookie()).toEqual(["__session=abc; Path=/; HttpOnly", "__csrf=def; Path=/"])
  })
})

describe("handle: Cache-Control no-store on authenticated responses (ASVS V14.3.2)", () => {
  test("an authenticated SSR page response is no-store", async () => {
    withValidSession()
    const response = await runHandle(
      makeEvent({ path: "/models", cookies: { __session: VALID_SESSION_ID } }),
      htmlResolve({ headers: { "Content-Type": "text/html", "Cache-Control": "public, max-age=600" } }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  test("a form-action response is no-store even without a session", async () => {
    const response = await runHandle(
      makeEvent({ path: "/login", method: "POST", headers: { "x-sveltekit-action": "true" } }),
    )
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  test("an authenticated form-action response is no-store", async () => {
    withValidSession()
    const response = await runHandle(
      makeEvent({ path: "/settings?/save", method: "POST", cookies: { __session: VALID_SESSION_ID } }),
    )
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  test("an /api response is no-store", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models" }),
      htmlResolve({ headers: { "Content-Type": "application/json" } }),
    )
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  test("a public page for an anonymous visitor keeps the caching the route chose", async () => {
    const response = await runHandle(
      makeEvent({ path: "/login" }),
      htmlResolve({ headers: { "Content-Type": "text/html", "Cache-Control": "public, max-age=60" } }),
    )
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60")
  })

  test("a public branding asset stays cacheable even when the browser carries a session", async () => {
    withValidSession()
    hookState.brandingAsset = new Uint8Array([1, 2, 3])
    try {
      const response = await runHandle(
        makeEvent({ path: "/assets/branding/logo.png", cookies: { __session: VALID_SESSION_ID } }),
      )
      expect(response.status).toBe(200)
      expect(response.headers.get("Cache-Control")).toBe("public, max-age=3600")
    } finally {
      hookState.brandingAsset = null
    }
  })
})

describe("handle: CSRF and auth decisions use the pathname the router sees", () => {
  test("an encoded-slash traversal into an exempt path is refused with 400 before the route runs", async () => {
    withValidSession()
    for (const path of [
      "/api/v1/models/x%2F..%2F..%2F..%2Fauth%2Flogout",
      "/api/v1/models/x%2f..%2f..%2f..%2fauth%2flogout",
      "/api/v1/models/x%5C..%5C..%5Cauth%5Clogout",
      "/api/v1/models/x%5c..",
      "/api/v1/models/%2E%2E.",
      "/api/v1/models/x%2e",
    ]) {
      const resolve = htmlResolve()
      const response = await runHandle(
        makeEvent({ path, method: "POST", cookies: { __session: VALID_SESSION_ID } }),
        resolve,
      )
      expect(response.status).toBe(400)
      expect(resolve.calls).toBe(0)
      expect(response.headers.get("Cache-Control")).toBe("no-store")
    }
  })

  test("encoded delimiters on safe methods to /api/ are refused too", async () => {
    const resolve = htmlResolve()
    const response = await runHandle(makeEvent({ path: "/api/v1/models/a%2Fb" }), resolve)
    expect(response.status).toBe(400)
    expect(resolve.calls).toBe(0)
  })

  test("a percent-encoded /api prefix is still treated as a guarded API path", async () => {
    withValidSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({ path: "/%61pi/v1/models", method: "POST", cookies: { __session: VALID_SESSION_ID } }),
      resolve,
    )
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { message: "CSRF token required" } })
    expect(resolve.calls).toBe(0)
  })

  test("a malformed percent sequence on an API path is refused with 400", async () => {
    const resolve = htmlResolve()
    const response = await runHandle(makeEvent({ path: "/api/v1/models%E0%A4%A", method: "POST" }), resolve)
    expect(response.status).toBe(400)
    expect(resolve.calls).toBe(0)
  })

  test("non-API pages with encoded slashes are left to the router", async () => {
    const resolve = htmlResolve()
    const response = await runHandle(makeEvent({ path: "/settings/guide%2Fintro" }), resolve)
    expect(response.status).toBe(200)
    expect(resolve.calls).toBe(1)
  })

  test("the exact exempt auth path keeps working without a CSRF header", async () => {
    withValidSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({
        path: "/api/v1/browser-sessions/current",
        method: "DELETE",
        cookies: { __session: VALID_SESSION_ID },
      }),
      resolve,
    )
    expect(response.status).toBe(200)
    expect(resolve.calls).toBe(1)
  })
})
