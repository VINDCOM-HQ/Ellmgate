import { beforeEach, describe, expect, mock, test } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-4000-8000-000000000002"
const CSRF = "csrf-token-value"
const ADMIN_UUID = "c0000000-0000-4000-8000-000000000003"
const PASSWORD = "Pr0xy-secret-value-81f2"
const USERNAME = "svc-ellmgate-proxy"

type AuthMode = "ok" | "unauthenticated" | "forbidden"
const state = { auth: "ok" as AuthMode, session: true, saveError: null as ApiError | null }
const saved: Array<{ tenantId: string; update: Record<string, unknown>; updatedBy?: string | null }> = []
const audits: Array<Record<string, unknown>> = []
const published: Array<{ tenantId: string; source: string }> = []

const STORED = {
  enabled: true,
  url: "http://proxy.corp.example:8080",
  bypass: ["corp.example"],
  credentialsConfigured: true,
  shareCredentialsWithTools: false,
  proxyResolvesNames: false,
  updatedAt: "2026-10-25T00:00:00.000Z",
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
    return {
      tenantId: TENANT,
      userId: "admin-sub",
      email: "admin@example.com",
      roles: [],
      session: state.session ? { id: "s", csrfToken: CSRF } : null,
    }
  },
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    if (request.method === "GET") return
    if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: async (tenantId: string, source: string) => {
      published.push({ tenantId, source })
    },
  },
}))

mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({
    userUuid: ADMIN_UUID,
    auditId: ADMIN_UUID,
    email: "admin@example.com",
    authSource: "oidc",
    isOwner: false,
  }),
}))

mock.module("#lib/server/network-proxy-settings.ts", () => ({
  CREDENTIALS_REQUIRED_FOR_NEW_URL: "Enter the proxy credentials again when you change the proxy URL",
  loadNetworkProxySettings: async () => STORED,
  saveNetworkProxySettings: async (tenantId: string, update: Record<string, unknown>, updatedBy: string | null) => {
    if (state.saveError) throw state.saveError
    saved.push({ tenantId, update, updatedBy })
    const credentials = update.credentials === undefined ? "kept" : update.credentials === null ? "cleared" : "replaced"
    return {
      before: { ...STORED, enabled: false, credentialsConfigured: false },
      after: {
        enabled: update.enabled,
        url: update.url,
        bypass: update.bypass,
        credentialsConfigured: credentials !== "cleared",
        shareCredentialsWithTools: update.shareCredentialsWithTools ?? false,
        proxyResolvesNames: update.proxyResolvesNames ?? false,
        updatedAt: "2026-10-25T01:00:00.000Z",
      },
      credentials,
    }
  },
}))

const { GET, PATCH } = await import("./+server")

function put(body: unknown, options: { csrf?: string | null } = {}): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" })
  const csrf = options.csrf === undefined ? CSRF : options.csrf
  if (csrf) headers.set("x-csrf-token", csrf)
  return PATCH({
    request: new Request("https://console.example.com/api/v1/settings/network-proxy", {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    }),
  } as never)
}

function get(): Promise<Response> {
  return GET({ request: new Request("https://console.example.com/api/v1/settings/network-proxy") } as never)
}

const VALID = {
  enabled: true,
  url: "HTTP://Proxy.Corp.Example:8080/",
  bypass: ["*.corp.example", "10.0.0.0/8"],
  credentials: { username: USERNAME, password: PASSWORD },
}

describe("/api/v1/settings/network-proxy", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.session = true
    state.saveError = null
    saved.length = 0
    audits.length = 0
    published.length = 0
  })

  test("returns 401 without a session or bearer", async () => {
    state.auth = "unauthenticated"
    expect((await get()).status).toBe(401)
    expect((await put(VALID)).status).toBe(401)
    expect(saved).toHaveLength(0)
  })

  test("returns 403 for a non-admin", async () => {
    state.auth = "forbidden"
    expect((await get()).status).toBe(403)
    expect((await put(VALID)).status).toBe(403)
    expect(saved).toHaveLength(0)
  })

  test("refuses a cookie-session write without the CSRF token", async () => {
    expect((await put(VALID, { csrf: null })).status).toBe(403)
    expect((await put(VALID, { csrf: "forged" })).status).toBe(403)
    expect(saved).toHaveLength(0)
    expect(audits).toHaveLength(0)
  })

  test("accepts a bearer write without a CSRF token", async () => {
    state.session = false
    expect((await put(VALID, { csrf: null })).status).toBe(200)
    expect(saved).toHaveLength(1)
  })

  test("serves the settings without credential material and with no-store", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body.data).toEqual(STORED)
    expect(body.data.credentials).toBeUndefined()
  })

  test("normalises the request, saves it for the caller's own tenant and never echoes the password", async () => {
    const response = await put(VALID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(saved).toEqual([
      {
        tenantId: TENANT,
        updatedBy: ADMIN_UUID,
        update: {
          enabled: true,
          url: "http://proxy.corp.example:8080",
          bypass: ["corp.example", "10.0.0.0/8"],
          credentials: { username: USERNAME, password: PASSWORD },
        },
      },
    ])
    const text = await response.text()
    expect(text).not.toContain(PASSWORD)
    expect(text).not.toContain(USERNAME)
    expect(JSON.parse(text).data.credentialsConfigured).toBe(true)
  })

  test("records the authenticated administrator as the editor", async () => {
    await put(VALID)
    expect(saved[0]?.updatedBy).toBe(ADMIN_UUID)
  })

  test("audits the change without credential material", async () => {
    await put(VALID)
    expect(audits).toHaveLength(1)
    const [audit] = audits
    expect(audit?.resource).toBe("network_proxy")
    expect(audit?.resourceId).toBe(TENANT)
    expect(audit?.action).toBe("network_proxy.updated")
    expect(audit?.details).toMatchObject({
      credentials: "replaced",
      change: { v: 1, fields: ["enabled", "bypass", "credentialsConfigured", "credentials"] },
    })
    const change = (audit?.details as { change: { masked: string[] } }).change
    expect(change.masked).toEqual(expect.arrayContaining(["credentialsConfigured", "credentials"]))
    expect(audit?.details).not.toHaveProperty("after")
    expect(JSON.stringify(audit)).not.toContain("proxy.corp.example")
    expect(JSON.stringify(audit)).not.toContain(PASSWORD)
    expect(JSON.stringify(audit)).not.toContain(USERNAME)
  })

  test("tells connected agents to refetch their configuration after a save", async () => {
    await put(VALID)
    expect(published).toEqual([{ tenantId: TENANT, source: "network-proxy" }])
    await put({ ...VALID, url: "ftp://proxy" })
    expect(published).toHaveLength(1)
  })

  test("audits sharing credentials with agent tools as its own change", async () => {
    await put({ ...VALID, shareCredentialsWithTools: true })
    expect(saved[0]?.update.shareCredentialsWithTools).toBe(true)
    expect((audits[0]?.details as { change: { fields: string[] } }).change.fields).toContain(
      "shareCredentialsWithTools",
    )
    expect((await put({ ...VALID, shareCredentialsWithTools: "yes" })).status).toBe(400)
  })

  test("audits letting the proxy resolve names as its own change and accepts only a boolean", async () => {
    await put({ ...VALID, proxyResolvesNames: true })
    expect(saved[0]?.update.proxyResolvesNames).toBe(true)
    const details = audits[0]?.details as { change: { fields: string[] } }
    expect(details.change.fields).toContain("proxyResolvesNames")
    for (const value of ["yes", 1, null]) {
      expect((await put({ ...VALID, proxyResolvesNames: value })).status).toBe(400)
    }
    expect(saved).toHaveLength(1)
  })

  test("refuses the name resolution switch for a non-admin, without CSRF or without a session", async () => {
    state.auth = "forbidden"
    expect((await put({ ...VALID, proxyResolvesNames: true })).status).toBe(403)
    state.auth = "unauthenticated"
    expect((await put({ ...VALID, proxyResolvesNames: true })).status).toBe(401)
    state.auth = "ok"
    expect((await put({ ...VALID, proxyResolvesNames: true }, { csrf: null })).status).toBe(403)
    expect(saved).toHaveLength(0)
    expect(audits).toHaveLength(0)
  })

  test("rejects a tenant smuggled in the body so one tenant cannot write another's proxy", async () => {
    expect((await put({ ...VALID, tenantId: FOREIGN_TENANT })).status).toBe(400)
    expect(saved).toHaveLength(0)
  })

  test("rejects invalid proxy settings", async () => {
    const cases: unknown[] = [
      { ...VALID, url: "socks5://proxy.corp:1080" },
      {
        ...VALID,
        url: credentialUrl({ scheme: "http", user: "user", password: "pass", host: "proxy.corp", port: 8080 }),
      },
      { ...VALID, url: "http://proxy.corp:8080/pac" },
      { ...VALID, enabled: true, url: null },
      { ...VALID, bypass: ["*"] },
      { ...VALID, bypass: ["corp.example:8443"] },
      { ...VALID, bypass: Array.from({ length: 101 }, (_, index) => `h${index}.corp`) },
      { ...VALID, credentials: { username: "a:b", password: "x" } },
      { ...VALID, credentials: { username: "svc", password: "" } },
      { ...VALID, credentials: { username: "svc", password: "line\nbreak" } },
      { enabled: true, url: "http://proxy.corp" },
      "http://proxy.corp",
    ]
    for (const body of cases) {
      expect({ body, status: (await put(body)).status }).toEqual({ body, status: 400 })
    }
    expect(saved).toHaveLength(0)
  })

  test("passes a changed URL with kept credentials back as a 400", async () => {
    state.saveError = new ApiError(
      400,
      "Enter the proxy credentials again when you change the proxy URL",
      "proxy_credentials_required",
    )
    const { credentials: _dropped, ...withoutCredentials } = VALID
    const response = await put({ ...withoutCredentials, url: "http://other-proxy.example:3128" })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("proxy_credentials_required")
    expect(audits).toHaveLength(0)
  })
})
