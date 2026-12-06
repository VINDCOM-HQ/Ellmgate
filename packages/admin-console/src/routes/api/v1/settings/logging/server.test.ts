import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-4000-8000-000000000002"
const CSRF = "csrf-token-value"
const ADMIN_UUID = "c0000000-0000-4000-8000-000000000003"

type AuthMode = "ok" | "unauthenticated" | "forbidden"
type View = {
  level: string | null
  components: Record<string, string>
  debugUntil: string | null
  updatedAt: string | null
}

type Poller = { replica: string; capabilities: string[]; lastSeenMs: number }

const state = {
  auth: "ok" as AuthMode,
  session: true,
  stored: { level: null, components: {}, debugUntil: null, updatedAt: null } as View,
  pollers: [] as Poller[] | null,
}
const saved: Array<{ tenantId: string; update: Record<string, unknown>; updatedBy: string | null }> = []
const audits: Array<Record<string, unknown>> = []
const published: Array<{ tenantId: string; source: string }> = []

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

mock.module("#lib/server/enrollment/gateway-pollers.ts", () => ({
  MANAGED_LOGGING_CAPABILITY: "managed-logging-v1",
  readGatewayPollers: async () => state.pollers,
  allRecentPollersSupportLogging: (list: Poller[] | null) =>
    list === null || list.every((poller) => poller.capabilities.includes("managed-logging-v1")),
}))

mock.module("#lib/server/logging-settings.ts", () => ({
  loadLoggingSettings: async () => state.stored,
  saveLoggingSettings: async (tenantId: string, update: Record<string, unknown>, updatedBy: string | null) => {
    saved.push({ tenantId, update, updatedBy })
    const before = state.stored
    const after: View =
      update.level === null
        ? { level: null, components: {}, debugUntil: null, updatedAt: null }
        : {
            level: String(update.level),
            components: (update.components as Record<string, string> | undefined) ?? {},
            debugUntil: (update.debugUntil as string | undefined) ?? null,
            updatedAt: "2026-12-05T01:00:00.000Z",
          }
    state.stored = after
    return { before, after }
  },
}))

const { GET, PATCH } = await import("./+server")

function patch(body: unknown, options: { csrf?: string | null } = {}): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" })
  const csrf = options.csrf === undefined ? CSRF : options.csrf
  if (csrf) headers.set("x-csrf-token", csrf)
  return PATCH({
    request: new Request("https://console.example.com/api/v1/settings/logging", {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    }),
  } as never)
}

function get(): Promise<Response> {
  return GET({ request: new Request("https://console.example.com/api/v1/settings/logging") } as never)
}

const VALID_UNTIL = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
const VALID = { level: "warn", components: { engine: "debug", gateway: "info" }, debugUntil: VALID_UNTIL }

describe("/api/v1/settings/logging", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.session = true
    state.stored = { level: null, components: {}, debugUntil: null, updatedAt: null }
    state.pollers = []
    saved.length = 0
    audits.length = 0
    published.length = 0
  })

  test("returns 401 without a session or bearer", async () => {
    state.auth = "unauthenticated"
    expect((await get()).status).toBe(401)
    expect((await patch(VALID)).status).toBe(401)
    expect(saved).toHaveLength(0)
  })

  test("returns 403 without the permission", async () => {
    state.auth = "forbidden"
    expect((await get()).status).toBe(403)
    expect((await patch(VALID)).status).toBe(403)
    expect(saved).toHaveLength(0)
  })

  test("refuses a cookie-session write without the CSRF token", async () => {
    expect((await patch(VALID, { csrf: null })).status).toBe(403)
    expect((await patch(VALID, { csrf: "forged" })).status).toBe(403)
    expect(saved).toHaveLength(0)
    expect(audits).toHaveLength(0)
    expect(published).toHaveLength(0)
  })

  test("accepts a bearer write without a CSRF token", async () => {
    state.session = false
    expect((await patch(VALID, { csrf: null })).status).toBe(200)
    expect(saved).toHaveLength(1)
  })

  test("serves the stored settings with no-store", async () => {
    state.stored = {
      level: "info",
      components: { webui: "error" },
      debugUntil: null,
      updatedAt: "2026-12-05T00:00:00.000Z",
    }
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data).toEqual(state.stored)
  })

  test("saves the setting for the caller's own tenant and records the administrator", async () => {
    const response = await patch(VALID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(saved).toEqual([{ tenantId: TENANT, update: VALID, updatedBy: ADMIN_UUID }])
    expect((await response.json()).data).toMatchObject({ level: "warn", components: VALID.components })
  })

  test("rejects trace, unknown components, unknown members and a smuggled tenant", async () => {
    const cases: unknown[] = [
      { level: "trace" },
      { level: "TRACE" },
      { level: "info", components: { bots: "debug" } },
      { level: "info", components: { engine: "trace" } },
      { level: null, components: { engine: "debug" } },
      { level: "info", format: "json" },
      { level: "info", tenantId: FOREIGN_TENANT },
      {},
      "debug",
    ]
    for (const body of cases) {
      expect({ body, status: (await patch(body)).status }).toEqual({ body, status: 400 })
    }
    expect(saved).toHaveLength(0)
    expect(audits).toHaveLength(0)
  })

  test("audits logging.updated with the changed fields and the before and after values", async () => {
    state.stored = {
      level: "info",
      components: { engine: "debug" },
      debugUntil: null,
      updatedAt: "2026-12-05T00:00:00.000Z",
    }
    await patch(VALID)
    expect(audits).toEqual([
      {
        status: 200,
        resource: "logging",
        resourceId: TENANT,
        action: "logging.updated",
        details: {
          changed: ["level", "components.gateway", "debugUntil"],
          before: { level: "info", components: { engine: "debug" }, debugUntil: null },
          after: { level: "warn", components: { engine: "debug", gateway: "info" }, debugUntil: VALID_UNTIL },
        },
      },
    ])
  })

  test("audits clearing the setting", async () => {
    state.stored = {
      level: "debug",
      components: { tui: "info" },
      debugUntil: null,
      updatedAt: "2026-12-05T00:00:00.000Z",
    }
    const response = await patch({ level: null })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ level: null, components: {}, debugUntil: null, updatedAt: null })
    expect(audits[0]?.details).toEqual({
      changed: ["level", "components.tui"],
      before: { level: "debug", components: { tui: "info" }, debugUntil: null },
      after: { level: null, components: {}, debugUntil: null },
    })
  })

  test("tells connected clients to refetch their configuration after a save", async () => {
    await patch(VALID)
    expect(published).toEqual([{ tenantId: TENANT, source: "logging" }])
    await patch({ level: "trace" })
    expect(published).toHaveLength(1)
  })

  test("saves a debug window and audits its change", async () => {
    const until = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const response = await patch({ level: "debug", debugUntil: until })
    expect(response.status).toBe(200)
    expect(saved[0]?.update).toEqual({ level: "debug", debugUntil: until })
    expect(audits[0]?.details).toMatchObject({ changed: ["level", "debugUntil"] })
  })

  test("refuses a debug window in the past, too far ahead, or without a debug level", async () => {
    const hour = 60 * 60 * 1000
    const cases: unknown[] = [
      { level: "debug", debugUntil: new Date(Date.now() - hour).toISOString() },
      { level: "debug", debugUntil: new Date(Date.now() + 8 * 24 * hour).toISOString() },
      { level: "info", debugUntil: new Date(Date.now() + hour).toISOString() },
      { level: "debug", debugUntil: "2026-12-06T00:00:00+01:00" },
      { level: "debug" },
      { level: "info", components: { webui: "debug" } },
      { level: "warn", components: { engine: "debug", gateway: "info" } },
    ]
    for (const body of cases) {
      const response = await patch(body)
      expect({ body, status: response.status }).toEqual({ body, status: 400 })
      expect(JSON.stringify(await response.json())).toContain("debugUntil")
    }
    expect(saved).toHaveLength(0)
  })

  test("refuses a level while a recently synced gateway lacks managed logging", async () => {
    state.pollers = [
      { replica: "r1", capabilities: ["device-assertion-v1", "managed-logging-v1"], lastSeenMs: Date.now() },
      { replica: "r2", capabilities: ["device-assertion-v1"], lastSeenMs: Date.now() },
    ]
    const response = await patch(VALID)
    expect(response.status).toBe(409)
    expect(response.headers.get("x-ellmgate-error-code") ?? JSON.stringify(await response.json())).toContain(
      "logging_unsupported_by_gateway",
    )
    expect(saved).toHaveLength(0)
    expect(published).toHaveLength(0)
  })

  test("still clears the setting and allows a level once every gateway supports it", async () => {
    state.pollers = [{ replica: "r2", capabilities: [], lastSeenMs: Date.now() }]
    expect((await patch({ level: null })).status).toBe(200)
    state.pollers = [{ replica: "r2", capabilities: ["managed-logging-v1"], lastSeenMs: Date.now() }]
    expect((await patch(VALID)).status).toBe(200)
    state.pollers = null
    expect((await patch(VALID)).status).toBe(200)
  })
})
