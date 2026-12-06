import { afterAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  VALID_CSRF,
  VALID_SESSION_ID,
  hookState,
  htmlResolve,
  makeEvent,
  requiresCsrfCheck,
  runHandle,
  withValidSession,
} from "./hooks.server.test-support"

const TOKEN = "/api/oidc/token"
const CHALLENGE = "/api/oidc/authorize-challenge"
const WEBUI_TOKEN = "/api/oidc/webui/token"
const FORM = { "Content-Type": "application/x-www-form-urlencoded" }
const HOSTILE = "https://evil.example"
const SELF = "http://localhost"

afterAll(() => {
  hookState.sessions.clear()
})

async function post(input: {
  path: string
  headers?: Record<string, string>
  cookies?: Record<string, string>
  fetchSite?: string | null
  method?: string
}) {
  const resolve = htmlResolve()
  const response = await runHandle(
    makeEvent({
      path: input.path,
      method: input.method ?? "POST",
      headers: { ...FORM, ...(input.headers ?? {}) },
      cookies: input.cookies ?? {},
      fetchSite: input.fetchSite === undefined ? null : input.fetchSite,
    }),
    resolve,
  )
  return { response, calls: resolve.calls }
}

async function refusal(response: Response) {
  return {
    status: response.status,
    code: response.headers.get("x-ellmgate-error-code"),
    cacheControl: response.headers.get("cache-control"),
  }
}

describe("the framework origin check is replaced by the console's own policy", () => {
  test("SvelteKit's built-in check is turned off in the one supported way and the policy runs in the hook", () => {
    const viteConfig = readFileSync(join(import.meta.dir, "..", "vite.config.ts"), "utf8")
    expect(viteConfig).toContain('csrf: { trustedOrigins: ["*"] }')
    expect(viteConfig).not.toMatch(/checkOrigin/)
    expect(viteConfig).toContain('"form-action": ["self"]')
    const hooks = readFileSync(join(import.meta.dir, "hooks.server.ts"), "utf8")
    const policyAt = hooks.indexOf("const crossSite = crossSiteRefusal(event, pathname)")
    expect(policyAt).toBeGreaterThan(hooks.indexOf("const pathname = pathDecision.pathname"))
    expect(policyAt).toBeLessThan(hooks.indexOf("const response = await resolve(event)"))
    expect(policyAt).toBeLessThan(hooks.indexOf("requiresCsrfCheck(pathname, event.request.method)"))
  })
})

describe("cookie-free OAuth endpoints", () => {
  test("are exempt from the CSRF double-submit gate", () => {
    for (const path of [TOKEN, CHALLENGE, WEBUI_TOKEN]) expect(requiresCsrfCheck(path, "POST"), path).toBe(false)
    expect(requiresCsrfCheck("/api/oidc/jwks", "POST")).toBe(true)
  })

  test("a native client with no Origin and no fetch metadata reaches the handler", async () => {
    for (const path of [TOKEN, CHALLENGE]) {
      const { calls } = await post({ path })
      expect(calls, path).toBe(1)
    }
  })

  test("a stray console cookie is ignored: no session lookup, no CSRF demand, the handler runs", async () => {
    withValidSession()
    for (const path of [TOKEN, CHALLENGE]) {
      const { response, calls } = await post({
        path,
        cookies: { __session: VALID_SESSION_ID, __csrf: VALID_CSRF },
        headers: { Origin: HOSTILE },
        fetchSite: "cross-site",
      })
      expect(calls, path).toBe(1)
      expect(response.headers.get("x-ellmgate-system-health")).toBeNull()
    }
  })

  test("path tricks cannot borrow the exemption", async () => {
    withValidSession()
    for (const path of [
      "/api/oidc/token/../../login",
      "/api/oidc/token/./../../settings",
      "/api/oidc/%2e%2e/v1/users",
    ]) {
      const { response, calls } = await post({
        path,
        cookies: { __session: VALID_SESSION_ID },
        headers: { Origin: HOSTILE },
      })
      expect({ path, calls, status: response.status }).toEqual({ path, calls: 0, status: 403 })
    }
    for (const path of ["/api/oidc/token%2F..%2F..%2Flogin", "/api/oidc/token%5C..%5C..%5Clogin"]) {
      const { response, calls } = await post({ path, cookies: { __session: VALID_SESSION_ID } })
      expect({ path, calls, status: response.status }).toEqual({ path, calls: 0, status: 400 })
    }
  })
})

describe("page form actions", () => {
  test("a cross-site post is refused before the action, with or without a console cookie", async () => {
    withValidSession()
    for (const cookies of [{ __session: VALID_SESSION_ID }, {}]) {
      const { response, calls } = await post({
        path: "/license",
        cookies,
        headers: { Origin: HOSTILE },
        fetchSite: "cross-site",
      })
      expect(calls).toBe(0)
      expect(await refusal(response)).toEqual({
        status: 403,
        code: "cross_site_request_forbidden",
        cacheControl: "no-store",
      })
    }
  })

  test("a cookie-bearing post with neither Sec-Fetch-Site nor Origin is refused", async () => {
    withValidSession()
    const { response, calls } = await post({ path: "/license", cookies: { __session: VALID_SESSION_ID } })
    expect(calls).toBe(0)
    expect((await refusal(response)).code).toBe("cross_site_request_forbidden")
  })

  test("a same-origin post reaches the action, by fetch metadata or by Origin", async () => {
    withValidSession()
    expect(
      (await post({ path: "/license", cookies: { __session: VALID_SESSION_ID }, fetchSite: "same-origin" })).calls,
    ).toBe(1)
    expect(
      (await post({ path: "/license", cookies: { __session: VALID_SESSION_ID }, headers: { Origin: SELF } })).calls,
    ).toBe(1)
  })

  test("same-site and user-initiated fetch metadata are not enough for a state change", async () => {
    withValidSession()
    for (const fetchSite of ["same-site", "none"]) {
      const { calls } = await post({
        path: "/license",
        cookies: { __session: VALID_SESSION_ID },
        headers: { Origin: SELF },
        fetchSite,
      })
      expect(calls, fetchSite).toBe(0)
    }
  })

  test("safe methods are never affected", async () => {
    for (const method of ["GET", "HEAD"]) {
      const { calls } = await post({ path: "/license", method, headers: { Origin: HOSTILE }, fetchSite: "cross-site" })
      expect(calls, method).toBe(1)
    }
  })
})

describe("cookie-authenticated API writes", () => {
  const path = "/api/v1/getting-started/dismissal"

  test("a cross-site write is refused even with a valid CSRF token", async () => {
    withValidSession()
    const { response, calls } = await post({
      path,
      cookies: { __session: VALID_SESSION_ID },
      headers: { "x-csrf-token": VALID_CSRF, Origin: HOSTILE },
      fetchSite: "cross-site",
    })
    expect(calls).toBe(0)
    expect((await refusal(response)).code).toBe("cross_site_request_forbidden")
  })

  test("a same-origin write without the CSRF token is still refused by the double-submit gate", async () => {
    withValidSession()
    const { response, calls } = await post({ path, cookies: { __session: VALID_SESSION_ID }, fetchSite: "same-origin" })
    expect(calls).toBe(0)
    expect((await refusal(response)).code).toBe("csrf_required")
  })

  test("a same-origin write with the CSRF token reaches the route", async () => {
    withValidSession()
    const { calls } = await post({
      path,
      cookies: { __session: VALID_SESSION_ID },
      headers: { "x-csrf-token": VALID_CSRF },
      fetchSite: "same-origin",
    })
    expect(calls).toBe(1)
  })

  test("a bearer-only write with no Origin keeps working", async () => {
    const { response } = await post({ path, headers: { Authorization: "Bearer a.b.c" } })
    expect(response.headers.get("x-ellmgate-error-code")).not.toBe("cross_site_request_forbidden")
  })
})

describe("the authorization challenge endpoint's CORS policy", () => {
  test("a preflight from a foreign origin gets no allowed origin and never credentials", async () => {
    const response = await runHandle(
      makeEvent({ path: CHALLENGE, method: "OPTIONS", headers: { Origin: HOSTILE } }),
      htmlResolve(),
    )
    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBeNull()
    expect(response.headers.get("access-control-allow-credentials")).toBeNull()
    expect(response.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS")
  })

  test("the token revocation endpoint shares the exact-allowlist, credential-free policy", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/oidc/revoke", method: "OPTIONS", headers: { Origin: HOSTILE } }),
      htmlResolve(),
    )
    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBeNull()
    expect(response.headers.get("access-control-allow-credentials")).toBeNull()
    expect(response.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS")
  })

  test("the native desktop scheme is not a WebUI origin for this endpoint", async () => {
    const response = await runHandle(
      makeEvent({ path: CHALLENGE, method: "OPTIONS", headers: { Origin: "tauri://localhost" } }),
      htmlResolve(),
    )
    expect(response.headers.get("access-control-allow-origin")).toBeNull()
  })

  test("the general allowlist preflight is unchanged", async () => {
    const response = await runHandle(
      makeEvent({ path: "/api/v1/models", method: "OPTIONS", headers: { Origin: "tauri://localhost" } }),
      htmlResolve(),
    )
    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBe("tauri://localhost")
    expect(response.headers.get("access-control-allow-credentials")).toBeNull()
  })
})
