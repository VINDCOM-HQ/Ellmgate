import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FEED_ID = "33330000-0000-4000-8000-000000000003"

type Role = "admin" | "member" | "unauthenticated"
let role: Role = "admin"
let licensed = true
let editionPresent = true
const calls: Array<{ op: string; tenantId: string; id?: string; input?: unknown }> = []
const audits: Array<{ status: number; details: Record<string, unknown> }> = []

const view = { id: FEED_ID, name: "Feed" }

const fakeConsole = {
  createSchema: z.object({ name: z.string().min(1) }).strict(),
  updateSchema: z.object({ enabled: z.boolean().optional() }).strict(),
  list: async (tenantId: string) => {
    calls.push({ op: "list", tenantId })
    return { feeds: [view], activePack: null }
  },
  create: async (
    tenantId: string,
    input: unknown,
    audit: (status: number, details: Record<string, unknown>) => Promise<void>,
  ) => {
    calls.push({ op: "create", tenantId, input })
    await audit(201, { operation: "web_threat_feed.create" })
    return view
  },
  update: async (
    tenantId: string,
    id: string | undefined,
    input: unknown,
    audit: (status: number, details: Record<string, unknown>) => Promise<void>,
  ) => {
    calls.push({ op: "update", tenantId, id, input })
    if (id !== FEED_ID) throw new ApiError(404, "Threat feed not found")
    await audit(200, { operation: "web_threat_feed.update", feedId: FEED_ID, changed: ["enabled"] })
    return view
  },
  remove: async (tenantId: string, id: string | undefined) => {
    calls.push({ op: "remove", tenantId, id })
    return { id: id ?? "" }
  },
  activate: async (tenantId: string, id: string | undefined) => {
    calls.push({ op: "activate", tenantId, id })
    return view
  },
  refresh: async (tenantId: string, id: string | undefined) => {
    calls.push({ op: "refresh", tenantId, id })
    return { status: "ok", activated: false, error: null, feed: view }
  },
}

import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (role === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (role === "member") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "admin-user", email: "admin@example.test" }
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    if (feature !== "webThreatFeeds" || !licensed)
      throw new ApiError(403, "This feature requires an Enterprise license.")
    return {}
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    audits.push({ status, details: options?.details ?? {} })
  },
}))
mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  loadThreatFeeds: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return fakeConsole
  },
}))

const list = await import("./+server")
const item = await import("./[id]/+server")
const fetchRoute = await import("./[id]/fetches/+server")
const activateRoute = await import("./[id]/activation/+server")

function request(method: string, body?: unknown): Request {
  return new Request("http://admin.test/api/v1/web-search/threat-feeds", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function call(handler: (event: never) => unknown, method: string, body?: unknown, id?: string): Promise<Response> {
  return Promise.resolve(handler({ request: request(method, body), params: id ? { id } : {} } as never) as Response)
}

function everyRoute(): Promise<Response[]> {
  return Promise.all([
    call(list.GET, "GET"),
    call(list.POST, "POST", { name: "x" }),
    call(item.PATCH, "PATCH", { enabled: false }, FEED_ID),
    call(item.DELETE, "DELETE", undefined, FEED_ID),
    call(fetchRoute.POST, "POST", undefined, FEED_ID),
    call(activateRoute.POST, "POST", undefined, FEED_ID),
  ])
}

beforeEach(() => {
  role = "admin"
  licensed = true
  editionPresent = true
  calls.length = 0
  audits.length = 0
})

describe("threat feed route shells", () => {
  it("refuses Community tenants with the licence 403 and no-store on every route", async () => {
    licensed = false
    const responses = await everyRoute()
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403, 403])
    expect(responses.every((response) => response.headers.get("cache-control") === "no-store")).toBe(true)
    expect(calls).toEqual([])
  })

  it("answers 403 license_required on every route when the Enterprise package is absent", async () => {
    editionPresent = false
    const responses = await everyRoute()
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403, 403])
    const codes = await Promise.all(responses.map(async (response) => (await response.json()).error.code))
    expect(codes.every((code) => code === "license_required")).toBe(true)
  })

  it("refuses non-admins and unauthenticated callers", async () => {
    role = "member"
    expect((await call(list.GET, "GET")).status).toBe(403)
    role = "unauthenticated"
    expect((await call(list.GET, "GET")).status).toBe(401)
  })

  it("validates the body with the module schema before calling it", async () => {
    expect((await call(list.POST, "POST", { name: "" })).status).toBe(400)
    expect((await call(item.PATCH, "PATCH", { unknown: true }, FEED_ID)).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("passes the caller's tenant, the path id and an audit sink, and returns the module result", async () => {
    const created = await call(list.POST, "POST", { name: "Feed" })
    expect(created.status).toBe(201)
    expect((await created.json()).data).toEqual(view)
    expect(audits).toEqual([
      { status: 201, details: { operation: "web_threat_feed.create", change: { v: 1, fields: [], masked: [] } } },
    ])
    expect((await call(item.PATCH, "PATCH", { enabled: true }, "other")).status).toBe(404)
    const refreshed = await call(fetchRoute.POST, "POST", undefined, FEED_ID)
    expect((await refreshed.json()).data.status).toBe("ok")
    expect(calls.map((entry) => [entry.op, entry.tenantId, entry.id ?? null])).toEqual([
      ["create", TENANT, null],
      ["update", TENANT, "other"],
      ["refresh", TENANT, FEED_ID],
    ])
  })

  it("records a feed update as a console change naming the changed fields without their values", async () => {
    const updated = await call(item.PATCH, "PATCH", { enabled: false }, FEED_ID)
    expect(updated.status).toBe(200)
    expect(audits).toEqual([
      {
        status: 200,
        details: {
          operation: "web_threat_feed.update",
          feedId: FEED_ID,
          change: { v: 1, fields: ["enabled"], masked: [] },
        },
      },
    ])
  })
})

describe("/api/v1/web-search/threat-feeds CSRF guard", () => {
  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck("/api/v1/web-search/threat-feeds", "POST")).toBe(true)
  })
})
