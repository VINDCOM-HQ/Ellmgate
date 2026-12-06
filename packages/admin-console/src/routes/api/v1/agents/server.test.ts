import { describe, it, expect, mock, beforeEach } from "bun:test"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  projectRows,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"

const HOME_AGENT_ID = "a2000000-0000-4000-8000-000000000002"
const FOREIGN_AGENT_ID = "a9000000-0000-4000-8000-000000000009"
const REVOKED_AGENT_ID = "a2000000-0000-4000-8000-000000000003"

const access = createAccessSimulator()
const deletes: string[] = []
const deleteConditions: SQL[] = []
const dialect = new PgDialect()

const agentRows: Record<string, unknown>[] = [
  { id: HOME_AGENT_ID, tenantId: HOME_TENANT_ID, hostname: "laptop-1", agentType: "tui", lastHeartbeatAt: new Date() },
  { id: FOREIGN_AGENT_ID, tenantId: FOREIGN_TENANT_ID, hostname: "foreign", agentType: "tui", lastHeartbeatAt: null },
  {
    id: REVOKED_AGENT_ID,
    tenantId: HOME_TENANT_ID,
    hostname: "revoked",
    agentType: "desktop",
    lastHeartbeatAt: null,
    revokedAt: new Date("2026-10-01T00:00:00Z"),
  },
]

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))

mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))
mock.module("#lib/server/signing-secret.ts", () => ({
  loadAuditSigningKey: async () => null,
}))

const selectChain = (projection?: Record<string, unknown>) => {
  const run = (condition: SQL) =>
    projectRows(
      agentRows.filter((row) => rowMatches(row, condition)),
      projection,
    )
  const fromChain = {
    leftJoin: () => fromChain,
    where: (condition: SQL) => ({
      orderBy: () => Promise.resolve(run(condition)),
      limit: () => Promise.resolve(run(condition)),
    }),
  }
  return { from: () => fromChain }
}

const fakeDb = () => ({
  select: selectChain,
  delete: () => ({
    where: (condition: SQL) => {
      deleteConditions.push(condition)
      const matched = agentRows.filter((row) => rowMatches(row, condition))
      deletes.push(...matched.map((row) => String(row.id)))
      return { returning: () => Promise.resolve(matched) }
    },
  }),
})

mock.module("#db", () => ({
  db: fakeDb,
  withTenantDbTransaction: async (_tenantId: string, callback: (tx: ReturnType<typeof fakeDb>) => Promise<unknown>) =>
    callback(fakeDb()),
}))

const list = await import("./+server")
const detail = await import("./[id]/+server")
const cleanups = await import("../agent-offline-cleanups/+server")

const listEvent = (init: RequestInit = {}, query = "") => routeEvent(`http://localhost/api/v1/agents${query}`, init)
const cleanupEvent = () => routeEvent("http://localhost/api/v1/agent-offline-cleanups", { method: "POST" })
const detailEvent = (id: string, init: RequestInit = {}) =>
  routeEvent(`http://localhost/api/v1/agents/${id}`, init, { id })

describe("GET /api/v1/agents", () => {
  beforeEach(() => access.signIn(adminPrincipal()))

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await list.GET(listEvent())).status).toBe(401)
  })

  it("returns 403 for a member without a fleet permission", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    expect((await list.GET(listEvent())).status).toBe(403)
  })

  it.each([{ view_fleet: true }, { view_all_usage: true }])("allows %p", async (flags) => {
    access.signIn(principal({ flags }))
    expect((await list.GET(listEvent())).status).toBe(200)
  })

  it("returns only the caller's tenant agents", async () => {
    const body = (await (await list.GET(listEvent())).json()) as { data: Array<{ id: string }>; nextCursor: null }
    expect(body.data.map((agent) => agent.id).sort()).toEqual([HOME_AGENT_ID, REVOKED_AGENT_ID].sort())
    expect(body.nextCursor).toBeNull()
  })

  it("pages by cursor without repeating an agent", async () => {
    const first = (await (await list.GET(listEvent({}, "?limit=1"))).json()) as {
      data: Array<{ id: string }>
      nextCursor: string
    }
    const second = (await (await list.GET(listEvent({}, `?limit=1&cursor=${first.nextCursor}`))).json()) as {
      data: Array<{ id: string }>
      nextCursor: string | null
    }
    expect([...first.data, ...second.data].map((agent) => agent.id).sort()).toEqual(
      [HOME_AGENT_ID, REVOKED_AGENT_ID].sort(),
    )
    expect(second.nextCursor).toBeNull()
  })

  it.each([["?limit=0"], ["?limit=501"], ["?page=2"], ["?cursor=%21"]])("refuses %s with 400", async (query) => {
    expect((await list.GET(listEvent({}, query))).status).toBe(400)
  })

  it("serves no collection-wide DELETE", () => {
    expect("DELETE" in list).toBe(false)
  })
})

describe("GET /api/v1/agents/[id]", () => {
  beforeEach(() => access.signIn(principal({ flags: { view_fleet: true } })))

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await detail.GET(detailEvent(HOME_AGENT_ID))).status).toBe(401)
  })

  it("returns 403 for a member without a fleet permission", async () => {
    access.signIn(principal())
    expect((await detail.GET(detailEvent(HOME_AGENT_ID))).status).toBe(403)
  })

  it("returns 400 for a non-UUID id", async () => {
    expect((await detail.GET(detailEvent("1 or 1=1"))).status).toBe(400)
  })

  it("returns 404 for a foreign-tenant agent", async () => {
    expect((await detail.GET(detailEvent(FOREIGN_AGENT_ID))).status).toBe(404)
  })

  it("returns the home agent", async () => {
    expect((await detail.GET(detailEvent(HOME_AGENT_ID))).status).toBe(200)
  })
})

describe("agent deletes stay admin-only", () => {
  beforeEach(() => {
    deletes.length = 0
  })

  it("rejects a fleet viewer deleting one agent or purging offline agents", async () => {
    access.signIn(principal({ flags: { view_fleet: true, view_all_usage: true } }))
    expect((await detail.DELETE(detailEvent(HOME_AGENT_ID, { method: "DELETE" }))).status).toBe(403)
    expect((await cleanups.POST(cleanupEvent())).status).toBe(403)
    expect(deletes).toEqual([])
  })

  it("does not delete a foreign-tenant agent", async () => {
    access.signIn(adminPrincipal())
    expect((await detail.DELETE(detailEvent(FOREIGN_AGENT_ID, { method: "DELETE" }))).status).toBe(404)
    expect(deletes).toEqual([])
  })

  it("returns 400 for a non-UUID id on delete", async () => {
    access.signIn(adminPrincipal())
    expect((await detail.DELETE(detailEvent("abc", { method: "DELETE" }))).status).toBe(400)
  })
})

describe("cleanup and the shared heartbeat threshold", () => {
  beforeEach(() => {
    deletes.length = 0
    deleteConditions.length = 0
    access.signIn(adminPrincipal())
  })

  it("reports status from the same thresholds the Agents page uses", async () => {
    const body = (await (await list.GET(listEvent())).json()) as {
      data: Array<{ id: string; status: string; isOnline: boolean; revokedAt: string | null }>
    }
    const home = body.data.find((agent) => agent.id === HOME_AGENT_ID)
    expect(home).toMatchObject({ status: "online", isOnline: true })
    const revoked = body.data.find((agent) => agent.id === REVOKED_AGENT_ID)
    expect(revoked).toMatchObject({ status: "offline", isOnline: false, revokedAt: "2026-10-01T00:00:00.000Z" })
  })

  it("purges never-seen registrations and skips revoked ones", async () => {
    const response = await cleanups.POST(cleanupEvent())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { deleted: expect.any(Number) } })
    const query = dialect.sqlToQuery(deleteConditions[0] as SQL)
    expect(query.sql).toContain('"agent_registration"."last_heartbeat_at" is null or')
    expect(query.sql).toContain('"agent_registration"."revoked_at" is null')
    expect(query.sql).toContain('"agent_registration"."agent_type" <> $')
  })

  it("refuses to clean up a revoked registration until it is restored", async () => {
    expect((await detail.DELETE(detailEvent(REVOKED_AGENT_ID, { method: "DELETE" }))).status).toBe(409)
    expect(deletes).toEqual([])
  })
})
