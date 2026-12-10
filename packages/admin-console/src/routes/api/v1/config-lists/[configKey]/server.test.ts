import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"

const access = createAccessSimulator()
const HOME_LIST = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_LIST = "c9000000-0000-4000-8000-000000000009"
const tables = {
  managed_config_list: [
    { id: HOME_LIST, tenantId: HOME_TENANT_ID, configKey: "instructions", entries: ["Old rule"] },
    { id: FOREIGN_LIST, tenantId: FOREIGN_TENANT_ID, configKey: "skills", entries: { paths: [], urls: [] } },
  ],
}
const fake = createFakeDb(tables)
const audits: number[] = []
const auditDetails: Array<Record<string, unknown> | undefined> = []
const published: string[] = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (
    _auth: unknown,
    _request: unknown,
    status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    audits.push(status)
    auditDetails.push(options?.details)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: (tenantId: string) => {
      published.push(tenantId)
    },
  },
}))
mock.module("#db", () => ({ db: fake.db }))

const handlers = await import("./+server")
const { GET, PUT } = handlers

const get = (configKey: string) =>
  GET(routeEvent(`http://localhost/api/v1/config-lists/${configKey}`, { method: "GET" }, { configKey }))

const put = (configKey: string, body: unknown) =>
  PUT(
    routeEvent(
      `http://localhost/api/v1/config-lists/${configKey}`,
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      { configKey },
    ),
  )

describe("PUT /api/v1/config-lists/{configKey}", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    audits.length = 0
    auditDetails.length = 0
    published.length = 0
  })

  it("serves GET and PUT only, and PUT is CSRF-checked", () => {
    expect(Object.keys(handlers).sort()).toEqual(["GET", "PUT"])
    expect(requiresCsrfCheck("/api/v1/config-lists/instructions", "PUT")).toBe(true)
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await put("instructions", { entries: ["x"] })).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a signed-in user who is not an admin", async () => {
    access.signIn(principal())
    expect((await put("instructions", { entries: ["x"] })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("answers 400 for a config key that does not exist, before reading anything", async () => {
    expect((await put("secrets", { entries: [] })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("answers 400 for malformed entries, a missing entries field or an unknown field", async () => {
    expect((await put("instructions", { entries: [""] })).status).toBe(400)
    expect((await put("instructions", {})).status).toBe(400)
    expect((await put("instructions", { entries: ["x"], configKey: "instructions" })).status).toBe(400)
    expect((await put("instructions", { entries: ["x"], tenantId: FOREIGN_TENANT_ID })).status).toBe(400)
    expect((await put("skills", { entries: { paths: [], urls: [], extra: [] } })).status).toBe(400)
    expect((await put("skills", { entries: { paths: [] } })).status).toBe(400)
    expect((await put("plugin", { entries: "x" })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("creates the caller's list when another tenant holds the same key (IDOR negative control)", async () => {
    const response = await put("skills", { entries: { paths: ["/skills"], urls: [] } })
    expect(response.status).toBe(201)
    expect(response.headers.get("location")).toBe("/api/v1/config-lists/skills")
    expect(fake.writes).toHaveLength(1)
    expect(fake.writes[0]).toMatchObject({
      op: "insert",
      values: { tenantId: HOME_TENANT_ID, configKey: "skills", entries: { paths: ["/skills"], urls: [] } },
    })
    expect(audits).toEqual([201])
    expect(published).toEqual([HOME_TENANT_ID])
  })

  it("replaces the caller's existing list, audits it and publishes the change", async () => {
    const response = await put("instructions", { entries: ["Rule 1", "Rule 2"] })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data).toEqual({ configKey: "instructions", entries: ["Rule 1", "Rule 2"] })
    expect(fake.writes).toEqual([expect.objectContaining({ op: "update", values: { entries: ["Rule 1", "Rule 2"] } })])
    expect(audits).toEqual([200])
    expect(auditDetails[0]).toEqual({ change: { v: 1, fields: ["entries"], masked: [] } })
    expect(JSON.stringify(auditDetails[0])).not.toContain("Rule 1")
    expect(published).toEqual([HOME_TENANT_ID])
  })

  it("accepts an empty list as the whole replacement", async () => {
    const response = await put("instructions", { entries: [] })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ configKey: "instructions", entries: [] })
  })
})

describe("GET /api/v1/config-lists/{configKey}", () => {
  beforeEach(() => {
    access.signIn(principal())
    fake.writes.length = 0
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await get("instructions")).status).toBe(401)
  })

  it("answers the caller's list to any signed-in user, never stored", async () => {
    const response = await get("instructions")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { configKey: "instructions", entries: ["Old rule"] } })
  })

  it("answers 400 for a config key that does not exist", async () => {
    const response = await get("secrets")
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_request")
  })

  it("answers 404 for another tenant's list (IDOR) and for a list never written", async () => {
    expect((await get("skills")).status).toBe(404)
    expect((await get("plugin")).status).toBe(404)
  })

  it("serves the path the PUT names in its Location", async () => {
    access.signIn(adminPrincipal())
    const created = await put("plugin", { entries: ["@acme/tool"] })
    expect(created.headers.get("location")).toBe("/api/v1/config-lists/plugin")
    expect(fake.writes[0]).toMatchObject({ op: "insert" })
  })
})
