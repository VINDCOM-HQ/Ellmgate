import { afterAll, describe, expect, test } from "bun:test"
import {
  VALID_CSRF,
  VALID_SESSION_ID,
  handle,
  hookState,
  htmlResolve,
  loggedCalls,
  makeEvent,
  resetClientAddressNoticesForTest,
  runHandle,
  withValidSession,
} from "./hooks.server.test-support"

describe("handle: CORS allowlist uses the shared validated origin parser", () => {
  const originalAdditional = process.env.ADDITIONAL_CORS_ORIGINS

  function restoreAdditional(): void {
    if (originalAdditional === undefined) delete process.env.ADDITIONAL_CORS_ORIGINS
    else process.env.ADDITIONAL_CORS_ORIGINS = originalAdditional
  }

  test("Origin: null never earns Access-Control-Allow-Origin, even with non-http entries configured", async () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "null,vscode-webview://abc123,app://bundle"
    try {
      const response = await runHandle(
        makeEvent({ path: "/api/v1/models", method: "OPTIONS", headers: { Origin: "null" } }),
      )
      expect(response.status).toBe(204)
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull()
      expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull()
    } finally {
      restoreAdditional()
    }
  })

  test("a configured https origin is matched after normalisation", async () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "https://webui.corp.example/"
    try {
      const response = await runHandle(
        makeEvent({ path: "/api/v1/models", method: "OPTIONS", headers: { Origin: "https://webui.corp.example" } }),
      )
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://webui.corp.example")
    } finally {
      restoreAdditional()
    }
  })

  test("an allowed cross-origin preflight earns the origin but never credentials", async () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "https://webui.corp.example"
    try {
      for (const origin of ["https://webui.corp.example", "tauri://localhost"]) {
        for (const path of ["/api/v1/models", "/internal/v1/health", "/mcp/servers"]) {
          const response = await runHandle(makeEvent({ path, method: "OPTIONS", headers: { Origin: origin } }))
          expect(response.status).toBe(204)
          expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin)
          expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull()
        }
      }
    } finally {
      restoreAdditional()
    }
  })

  test("an allowed cross-origin bearer request earns the origin but never credentials", async () => {
    const response = await runHandle(
      makeEvent({
        path: "/api/v1/models",
        method: "GET",
        headers: { Origin: "tauri://localhost", Authorization: "Bearer a.b.c" },
      }),
    )
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("tauri://localhost")
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull()
  })
})

function jwtSegment(claims: Record<string, string>): string {
  return Buffer.from(JSON.stringify(claims)).toString("base64url")
}

function jwtShaped(signature: string): string {
  return [jwtSegment({ alg: "ES256" }), jwtSegment({ sub: "x" }), signature].join(".")
}

describe("handle: per-address bucket consumed before any credential is verified", () => {
  const JWT_SHAPED = (index: number) => jwtShaped(`junk${index}`)

  function resetLimiter(allowance: number): void {
    hookState.addressAllowance = allowance
    hookState.limiterLog.length = 0
  }

  afterAll(() => {
    hookState.addressAllowance = Number.POSITIVE_INFINITY
    hookState.sso = false
  })

  test("rotating junk bearer tokens from one address share one bucket and are refused once it is spent", async () => {
    resetLimiter(2)
    const statuses: number[] = []
    for (let index = 0; index < 3; index += 1) {
      const response = await runHandle(
        makeEvent({ path: "/api/v1/models", headers: { Authorization: `Bearer junk-token-${index}` } }),
      )
      statuses.push(response.status)
      if (response.status === 429) expect(response.headers.get("Retry-After")).toBe("7")
    }
    expect(statuses.slice(0, 2).every((status) => status !== 429)).toBe(true)
    expect(statuses[2]).toBe(429)
    const addressKeys = hookState.limiterLog.filter((entry) => entry.startsWith("address:"))
    expect(new Set(addressKeys)).toEqual(new Set(["address:api:ip:203.0.113.7"]))
    expect(hookState.limiterLog.filter((entry) => entry.startsWith("principal:"))).toHaveLength(2)
  })

  test("random session cookies on an auth route rotate nothing: the address bucket still applies", async () => {
    resetLimiter(1)
    const first = await runHandle(
      makeEvent({ path: "/api/v1/browser-sessions", method: "POST", cookies: { __session: "a".repeat(43) } }),
    )
    const second = await runHandle(
      makeEvent({ path: "/api/v1/browser-sessions", method: "POST", cookies: { __session: "b".repeat(43) } }),
    )
    expect(first.status).not.toBe(429)
    expect(second.status).toBe(429)
  })

  test("the address bucket is consumed before a bearer is verified, and a spent bucket never reaches verification", async () => {
    hookState.sso = true
    resetLimiter(1)
    await runHandle(makeEvent({ path: "/api/v1/models", headers: { Authorization: `Bearer ${JWT_SHAPED(1)}` } }))
    expect(hookState.limiterLog[0]).toBe("address:api:ip:203.0.113.7")
    expect(hookState.limiterLog).toContain("verify-bearer")
    expect(hookState.limiterLog.indexOf("verify-bearer")).toBeGreaterThan(0)

    hookState.limiterLog.length = 0
    const refused = await runHandle(
      makeEvent({ path: "/api/v1/models", headers: { Authorization: `Bearer ${JWT_SHAPED(2)}` } }),
    )
    expect(refused.status).toBe(429)
    expect(hookState.limiterLog).not.toContain("verify-bearer")
    hookState.sso = false
  })
})

describe("handle: the gateway's service token keeps its own budget on the internal routes", () => {
  afterAll(() => {
    hookState.addressAllowance = Number.POSITIVE_INFINITY
  })

  test("a valid service token on an internal gateway route never consumes the shared address bucket", async () => {
    hookState.addressAllowance = 0
    hookState.limiterLog.length = 0
    const response = await runHandle(
      makeEvent({
        path: "/internal/v1/gateway/enrollment-revocations",
        headers: { Authorization: `Bearer ${hookState.serviceToken}` },
      }),
    )
    expect(response.status).not.toBe(429)
    expect(hookState.limiterLog.some((entry) => entry.startsWith("address:"))).toBe(false)
    expect(hookState.limiterLog.some((entry) => entry.startsWith("principal:"))).toBe(true)
  })

  test("a wrong token on an internal route, or the service token elsewhere, still meets the address bucket", async () => {
    for (const event of [
      makeEvent({
        path: "/internal/v1/gateway/enrollment-revocations",
        headers: { Authorization: "Bearer not-the-service-token" },
      }),
      makeEvent({ path: "/api/v1/models", headers: { Authorization: `Bearer ${hookState.serviceToken}` } }),
    ]) {
      hookState.addressAllowance = 0
      hookState.limiterLog.length = 0
      expect((await runHandle(event)).status).toBe(429)
      expect(hookState.limiterLog[0]?.startsWith("address:")).toBe(true)
    }
  })
})

describe("handle: an undeterminable client address is a misconfiguration", () => {
  const throwing = () => {
    throw new Error("Address header was specified but is absent from request")
  }

  test("a guarded route answers 503 and logs the misconfiguration without reaching the route", async () => {
    resetClientAddressNoticesForTest()
    loggedCalls.length = 0
    hookState.limiterLog.length = 0
    const resolve = htmlResolve()
    const response = await runHandle(makeEvent({ path: "/api/v1/models", clientAddress: throwing }), resolve)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { message: "Service unavailable" } })
    expect(resolve.calls).toBe(0)
    expect(hookState.limiterLog).toEqual([])
    expect(loggedCalls.filter((call) => call.level === "error" && call.context.outcome === "unknown")).toHaveLength(1)
  })

  test("an empty address is treated the same way, and the log is not repeated on every request", async () => {
    resetClientAddressNoticesForTest()
    loggedCalls.length = 0
    for (let index = 0; index < 3; index += 1) {
      const response = await runHandle(makeEvent({ path: "/api/v1/models", clientAddress: () => "" }))
      expect(response.status).toBe(503)
    }
    expect(loggedCalls.filter((call) => call.context.outcome === "unknown")).toHaveLength(1)
  })

  test("health probes and unguarded pages keep working", async () => {
    for (const path of ["/health", "/ready", "/login"]) {
      const response = await runHandle(makeEvent({ path, clientAddress: throwing }))
      expect(response.status).not.toBe(503)
    }
  })
})

describe("handle: a private peer without ADDRESS_HEADER is reported once", () => {
  const original = process.env.ADDRESS_HEADER

  afterAll(() => {
    if (original === undefined) delete process.env.ADDRESS_HEADER
    else process.env.ADDRESS_HEADER = original
  })

  const warnings = () =>
    loggedCalls.filter(
      (call) => call.level === "warn" && call.context.outcome === "private_peer_without_address_header",
    )

  test("warns once for a private or loopback peer when the header is unset", async () => {
    delete process.env.ADDRESS_HEADER
    resetClientAddressNoticesForTest()
    loggedCalls.length = 0
    for (const address of ["10.0.0.5", "127.0.0.1", "192.168.1.9"]) {
      await runHandle(makeEvent({ path: "/api/v1/models", clientAddress: () => address }))
    }
    expect(warnings()).toHaveLength(1)
  })

  test("stays quiet for a public peer, or when ADDRESS_HEADER is set", async () => {
    delete process.env.ADDRESS_HEADER
    resetClientAddressNoticesForTest()
    loggedCalls.length = 0
    await runHandle(makeEvent({ path: "/api/v1/models", clientAddress: () => "203.0.113.7" }))
    process.env.ADDRESS_HEADER = "X-Forwarded-For"
    await runHandle(makeEvent({ path: "/api/v1/models", clientAddress: () => "10.0.0.5" }))
    expect(warnings()).toHaveLength(0)
  })
})

describe("handle: a configured address header that a direct caller does not send", () => {
  const original = process.env.ADDRESS_HEADER
  const absentHeader = () => {
    throw new Error("Address header was specified with ADDRESS_HEADER=x-forwarded-for but is absent from request")
  }

  afterAll(() => {
    if (original === undefined) delete process.env.ADDRESS_HEADER
    else process.env.ADDRESS_HEADER = original
    hookState.addressAllowance = Number.POSITIVE_INFINITY
  })

  test("a service-token request with ADDRESS_HEADER set and no header is served on the socket address", async () => {
    process.env.ADDRESS_HEADER = "X-Forwarded-For"
    hookState.addressAllowance = Number.POSITIVE_INFINITY
    hookState.limiterLog.length = 0
    const response = await runHandle(
      makeEvent({
        path: "/internal/v1/gateway/enrollment-revocations",
        headers: { Authorization: `Bearer ${hookState.serviceToken}` },
        clientAddress: absentHeader,
        socketAddress: "10.0.0.20",
      }),
    )
    expect(response.status).not.toBe(503)
    const principal = hookState.limiterLog.filter((entry) => entry.startsWith("principal:"))
    expect(principal).toHaveLength(1)
    expect(principal[0]?.endsWith(":10.0.0.20")).toBe(true)
  })

  test("a request that carries the header but cannot be resolved still answers 503", async () => {
    process.env.ADDRESS_HEADER = "X-Forwarded-For"
    const response = await runHandle(
      makeEvent({
        path: "/api/v1/models",
        headers: { "X-Forwarded-For": "198.51.100.4" },
        clientAddress: () => {
          throw new Error("XFF_DEPTH is 2, but only found 1 addresses")
        },
        socketAddress: "10.0.0.22",
      }),
    )
    expect(response.status).toBe(503)
  })

  test("no header and no socket address answers 503", async () => {
    process.env.ADDRESS_HEADER = "X-Forwarded-For"
    const response = await runHandle(makeEvent({ path: "/api/v1/models", clientAddress: absentHeader }))
    expect(response.status).toBe(503)
  })
})

describe("handle: one bearer parser for the principal bucket", () => {
  test("the Bearer scheme is matched case-insensitively, as the service token check does", async () => {
    const keys: string[] = []
    for (const scheme of ["Bearer", "bearer"]) {
      hookState.limiterLog.length = 0
      await runHandle(makeEvent({ path: "/api/v1/models", headers: { Authorization: `${scheme} same-opaque-token` } }))
      keys.push(...hookState.limiterLog.filter((entry) => entry.startsWith("principal:")))
    }
    expect(keys).toHaveLength(2)
    expect(keys[0]).toContain(":b:")
    expect(keys[1]).toBe(keys[0])
  })
})

describe("handle: the auto-provision path uses the shared bearer parser", () => {
  test("a lowercase scheme with extra whitespace still reaches bearer verification", async () => {
    hookState.sso = true
    hookState.limiterLog.length = 0
    await runHandle(
      makeEvent({
        path: "/api/v1/models",
        headers: { Authorization: "bearer   " + jwtShaped("junk") },
      }),
    )
    expect(hookState.limiterLog).toContain("verify-bearer")
    hookState.sso = false
  })
})

describe("handle: the socket fallback is limited to direct callers", () => {
  const original = process.env.ADDRESS_HEADER
  const absentHeader = () => {
    throw new Error("Address header was specified with ADDRESS_HEADER=x-forwarded-for but is absent from request")
  }

  afterAll(() => {
    if (original === undefined) delete process.env.ADDRESS_HEADER
    else process.env.ADDRESS_HEADER = original
  })

  test("a stripped header on a normal route answers 503 even with a socket address", async () => {
    process.env.ADDRESS_HEADER = "X-Forwarded-For"
    for (const path of [
      "/api/v1/models",
      "/api/v1/browser-sessions",
      "/api/v1/device/bootstrap",
      "/api/v1/device/bot-host/key-rotations",
    ]) {
      const response = await runHandle(makeEvent({ path, clientAddress: absentHeader, socketAddress: "10.0.0.30" }))
      expect(response.status).toBe(503)
    }
  })

  test("direct callers on the internal and bot host routes are served on the socket address", async () => {
    process.env.ADDRESS_HEADER = "X-Forwarded-For"
    for (const path of [
      "/internal/v1/gateway/enrollment-revocations",
      "/internal/v1/extension-service/status",
      "/api/v1/device/bot-host/delegations",
      "/api/v1/device/bot-host/turn-config",
    ]) {
      hookState.limiterLog.length = 0
      const response = await runHandle(makeEvent({ path, clientAddress: absentHeader, socketAddress: "10.0.0.31" }))
      expect(response.status).not.toBe(503)
      expect(hookState.limiterLog.some((entry) => entry.endsWith("10.0.0.31"))).toBe(true)
    }
  })

  test("using the fallback while ADDRESS_HEADER is set logs a rate-limited warning", async () => {
    process.env.ADDRESS_HEADER = "X-Forwarded-For"
    resetClientAddressNoticesForTest()
    loggedCalls.length = 0
    for (let index = 0; index < 3; index += 1) {
      await runHandle(
        makeEvent({
          path: "/api/v1/device/bot-host/delegations",
          clientAddress: absentHeader,
          socketAddress: "10.0.0.32",
        }),
      )
    }
    const warnings = loggedCalls.filter((call) => call.level === "warn" && call.context.outcome === "socket_fallback")
    expect(warnings).toHaveLength(1)
  })

  test("no warning when ADDRESS_HEADER is unset", async () => {
    delete process.env.ADDRESS_HEADER
    resetClientAddressNoticesForTest()
    loggedCalls.length = 0
    await runHandle(
      makeEvent({ path: "/api/v1/device/bot-host/delegations", clientAddress: () => "", socketAddress: "10.0.0.33" }),
    )
    expect(loggedCalls.filter((call) => call.context.outcome === "socket_fallback")).toHaveLength(0)
  })
})

describe("handle: a session that must change its temporary password", () => {
  function restrictedSession(): void {
    hookState.sessions.set(VALID_SESSION_ID, {
      tenantId: "tenant-1",
      userId: "user-1",
      csrfToken: VALID_CSRF,
      passwordChangeRequired: true,
    })
  }

  test("a console page navigation is redirected to the forced change page", async () => {
    restrictedSession()
    const resolve = htmlResolve()
    const response = await runHandle(makeEvent({ path: "/users", cookies: { __session: VALID_SESSION_ID } }), resolve)
    expect(response.status).toBe(303)
    expect(response.headers.get("Location")).toBe("/login/change-password")
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(resolve.calls).toBe(0)
  })

  test("the forced change page itself renders", async () => {
    restrictedSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({ path: "/login/change-password", cookies: { __session: VALID_SESSION_ID } }),
      resolve,
    )
    expect(response.status).toBe(200)
    expect(resolve.calls).toBe(1)
  })

  test("a client-side data request is left to the layout load to redirect", async () => {
    restrictedSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({ path: "/users", cookies: { __session: VALID_SESSION_ID }, isDataRequest: true }),
      resolve,
    )
    expect(resolve.calls).toBe(1)
    expect(response.status).toBe(200)
  })

  test("an unrestricted session navigates normally", async () => {
    withValidSession()
    const resolve = htmlResolve()
    const response = await runHandle(makeEvent({ path: "/users", cookies: { __session: VALID_SESSION_ID } }), resolve)
    expect(response.status).toBe(200)
    expect(resolve.calls).toBe(1)
  })
})

describe("handle: a console session without console_access", () => {
  function memberSession(): void {
    withValidSession()
    hookState.consoleAccess = false
    hookState.destroyedSessions = []
  }

  afterAll(() => {
    hookState.consoleAccess = true
  })

  test.each(["/", "/users", "/models", "/settings"])("is refused on the console page %s and ended", async (path) => {
    memberSession()
    const resolve = htmlResolve()
    const response = await runHandle(makeEvent({ path, cookies: { __session: VALID_SESSION_ID } }), resolve)
    expect(response.status).toBe(303)
    expect(response.headers.get("Location")).toBe("/login/app-account")
    expect(resolve.calls).toBe(0)
    expect(hookState.destroyedSessions).toEqual([VALID_SESSION_ID])
    hookState.consoleAccess = true
  })

  test.each(["/api/v1/users", "/api/v1/models", "/api/v1/roles"])(
    "is refused 403 on the cookie API %s",
    async (path) => {
      memberSession()
      const resolve = htmlResolve()
      const response = await runHandle(makeEvent({ path, cookies: { __session: VALID_SESSION_ID } }), resolve)
      expect(response.status).toBe(403)
      expect(response.headers.get("x-ellmgate-error-code") ?? (await response.text())).toContain(
        "console_access_denied",
      )
      expect(resolve.calls).toBe(0)
      hookState.consoleAccess = true
    },
  )

  test("never touches a bearer client call", async () => {
    memberSession()
    const resolve = htmlResolve()
    const response = await runHandle(
      makeEvent({
        path: "/api/v1/device/config",
        cookies: { __session: VALID_SESSION_ID },
        headers: { Authorization: "Bearer a.b.c" },
      }),
      resolve,
    )
    expect(resolve.calls).toBe(1)
    expect(response.status).not.toBe(403)
    expect(hookState.destroyedSessions).toEqual([])
    hookState.consoleAccess = true
  })

  test("leaves the issuer endpoints alone", async () => {
    memberSession()
    const resolve = htmlResolve()
    await runHandle(
      makeEvent({ path: "/api/oidc/authorize-challenge", cookies: { __session: VALID_SESSION_ID } }),
      resolve,
    )
    expect(resolve.calls).toBe(1)
    expect(hookState.destroyedSessions).toEqual([])
    hookState.consoleAccess = true
  })
})

describe("handle: system health header", () => {
  test.each(["/health", "/ready"])("an unauthenticated %s response carries no health header", async (path) => {
    const response = await runHandle(makeEvent({ path }))
    expect(response.headers.get("x-ellmgate-system-health")).toBeNull()
  })

  test("an anonymous API response carries no health header", async () => {
    const response = await runHandle(makeEvent({ path: "/api/v1/models" }))
    expect(response.headers.get("x-ellmgate-system-health")).toBeNull()
  })

  test("an unknown session cookie gets no health header", async () => {
    const response = await runHandle(makeEvent({ path: "/api/v1/models", cookies: { __session: "not-a-session" } }))
    expect(response.headers.get("x-ellmgate-system-health")).toBeNull()
  })

  test("a signed-in browser session gets the health header", async () => {
    withValidSession()
    const response = await runHandle(makeEvent({ path: "/api/v1/models", cookies: { __session: VALID_SESSION_ID } }))
    expect(["ok", "degraded", "error"]).toContain(response.headers.get("x-ellmgate-system-health") ?? "")
  })

  test("cross-origin callers are not offered the health header", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models", method: "OPTIONS", headers: { Origin: "http://localhost:5173" } }),
    )
    expect(response.headers.get("Access-Control-Expose-Headers") ?? "").not.toContain("x-ellmgate-system-health")
  })
})

describe("handle: bearer user provisioning failure is logged, not swallowed", () => {
  const JWT = jwtShaped("provision")

  afterAll(() => {
    hookState.sso = false
    hookState.bearerClaims = null
    hookState.bearerUpsertFailure = null
  })

  test("a failed upsert writes a warn line with the error object and no identity fields", async () => {
    hookState.sso = true
    hookState.bearerClaims = {
      tenantDirectoryId: "directory-1",
      userId: "subject-1",
      email: "person@example.test",
      idpType: "generic",
      groups: [],
    }
    const failure = new Error("unique violation")
    hookState.bearerUpsertFailure = failure
    loggedCalls.length = 0
    await runHandle(makeEvent({ path: "/api/v1/models", headers: { Authorization: `Bearer ${JWT}` } }))
    const warned = loggedCalls.find((call) => call.message === "bearer user provisioning failed")
    expect(warned?.level).toBe("warn")
    expect(warned?.context).toMatchObject({ event: "bearer_user_upsert_failed", tenantId: "tenant-1", error: failure })
    expect(JSON.stringify(warned?.context)).not.toContain("person@example.test")
  })
})

describe("console startup binds the OIDC warning logger", () => {
  test("an issuer tenant fallback warning reaches the console logger", async () => {
    const { OidcToken } = await import("@vindcom/enterprise-core/oidc/token-validation")
    const issuer = "https://issuer-bound.example.test"
    loggedCalls.length = 0
    OidcToken.extractClaims({ iss: issuer, sub: "subject-1" }, { userId: "sub", email: "email", displayName: "name" })
    expect(loggedCalls).toContainEqual({
      level: "warn",
      message: "oidc issuer used as tenant directory id; set SSO_TENANT_ID",
      context: { event: "oidc_issuer_tenant_fallback", issuer },
    })
  })
})
