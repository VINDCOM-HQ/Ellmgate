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
import { REQUIRED_ENGINE_CONTRACT } from "#lib/server/agent-update-status.ts"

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

const HOME_USER_ID = "b2000000-0000-4000-8000-000000000002"
const homeSignal = {
  source: "audit_batch" as const,
  userId: HOME_USER_ID,
  agentType: "desktop",
  clientVersion: "1.1.0",
  reason: "audit_content_unknown",
  seenCount: 1,
  firstSeenAt: "2026-12-09T00:00:00.000Z",
  lastSeenAt: "2026-12-09T00:00:00.000Z",
}
const signalsByTenant: Record<string, (typeof homeSignal)[]> = {
  [HOME_TENANT_ID]: [homeSignal],
  [FOREIGN_TENANT_ID]: [{ ...homeSignal, agentType: "tui" }],
}
const signalTenants: string[] = []

import * as __actualSignals from "#lib/server/client-compatibility-signals.ts"
mock.module("#lib/server/client-compatibility-signals.ts", () => ({
  ...__actualSignals,
  recentCompatibilitySignals: async (tenantId: string) => {
    signalTenants.push(tenantId)
    return signalsByTenant[tenantId] ?? []
  },
}))
process.env.ADMIN_CONSOLE_VERSION = "1.1.0"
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

describe("GET /api/v1/agents client update status", () => {
  const OUTDATED_AGENT_ID = "a2000000-0000-4000-8000-000000000011"
  const CURRENT_AGENT_ID = "a2000000-0000-4000-8000-000000000012"
  const UNREPORTED_AGENT_ID = "a2000000-0000-4000-8000-000000000013"
  const OLDER_AGENT_ID = "a2000000-0000-4000-8000-000000000014"
  const INTEGRATION_AGENT_ID = "a2000000-0000-4000-8000-000000000015"
  const NEWER_AGENT_ID = "a2000000-0000-4000-8000-000000000016"
  const SIGNALLED_AGENT_ID = "a2000000-0000-4000-8000-000000000017"
  const FOREIGN_OUTDATED_AGENT_ID = "a9000000-0000-4000-8000-000000000019"
  const C = REQUIRED_ENGINE_CONTRACT
  const base = { userId: HOME_USER_ID, lastHeartbeatAt: new Date(), configStatus: null, configContract: C }
  const reportRows: Record<string, unknown>[] = [
    {
      ...base,
      id: OUTDATED_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      hostname: "outdated",
      agentType: "desktop",
      agentVersion: "1.0.0",
      engineVersion: "1.0.0",
      configStatus: "engine_update_required",
      createdAt: new Date("2026-12-01T00:00:00Z"),
    },
    {
      ...base,
      id: CURRENT_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      hostname: "current",
      agentType: "tui",
      agentVersion: "1.1.0",
      engineVersion: "1.1.0",
      createdAt: new Date("2026-12-02T00:00:00Z"),
    },
    {
      ...base,
      id: UNREPORTED_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      hostname: "unreported",
      agentType: "vscode",
      agentVersion: "legacy",
      engineVersion: null,
      configContract: null,
      createdAt: new Date("2026-12-03T00:00:00Z"),
    },
    {
      ...base,
      id: OLDER_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      hostname: "older",
      agentType: "tui",
      agentVersion: "1.0.0",
      engineVersion: "1.0.0",
      configContract: C,
      createdAt: new Date("2026-12-04T00:00:00Z"),
    },
    {
      ...base,
      id: INTEGRATION_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      hostname: "integration",
      agentType: "integration",
      agentVersion: "gateway",
      configContract: null,
      createdAt: new Date("2026-12-05T00:00:00Z"),
    },
    {
      ...base,
      id: NEWER_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      hostname: "newer",
      agentType: "tui",
      agentVersion: "1.2.0",
      engineVersion: "1.2.0",
      createdAt: new Date("2026-12-06T00:00:00Z"),
    },
    {
      ...base,
      id: SIGNALLED_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      hostname: "signalled",
      agentType: "desktop",
      agentVersion: "1.1.0",
      engineVersion: "1.1.0",
      createdAt: new Date("2026-12-07T00:00:00Z"),
    },
    {
      ...base,
      id: FOREIGN_OUTDATED_AGENT_ID,
      tenantId: FOREIGN_TENANT_ID,
      userId: HOME_USER_ID,
      hostname: "foreign-outdated",
      agentType: "tui",
      agentVersion: "1.1.0",
      engineVersion: "1.1.0",
      configStatus: "config_format_unsupported",
      createdAt: new Date("2026-12-08T00:00:00Z"),
    },
  ]
  const fixtureIds = reportRows.map((row) => String(row.id))

  type Listed = {
    id: string
    agentType: string
    agentVersion: string
    engineVersion: string | null
    configStatus: string | null
    configContract: number | null
    updateStatus: string | null
  }

  const listed = async (query = "") =>
    (await (await list.GET(listEvent({}, query))).json()) as { data: Listed[]; nextCursor: string | null }

  beforeEach(() => {
    access.signIn(principal({ flags: { view_fleet: true } }))
    for (const id of fixtureIds) {
      const index = agentRows.findIndex((row) => row.id === id)
      if (index >= 0) agentRows.splice(index, 1)
    }
    agentRows.push(...reportRows.map((row) => ({ ...row })))
  })

  it("returns 401 for an unauthenticated filter request", async () => {
    access.signOut()
    expect((await list.GET(listEvent({}, "?updateStatus=update_required"))).status).toBe(401)
  })

  it("returns 403 for a filter request without a fleet permission", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    expect((await list.GET(listEvent({}, "?updateStatus=update_required"))).status).toBe(403)
  })

  it("rates every client with the server-side helper and returns its app and versions", async () => {
    const body = await listed()
    const byId = new Map(body.data.map((agent) => [agent.id, agent]))
    expect(byId.get(OUTDATED_AGENT_ID)).toMatchObject({
      agentType: "desktop",
      agentVersion: "1.0.0",
      engineVersion: "1.0.0",
      configStatus: "engine_update_required",
      configContract: C,
      updateStatus: "update_required",
    })
    expect(byId.get(CURRENT_AGENT_ID)).toMatchObject({ updateStatus: "up_to_date" })
    expect(byId.get(UNREPORTED_AGENT_ID)).toMatchObject({ updateStatus: "unknown", configContract: null })
    expect(byId.get(OLDER_AGENT_ID)).toMatchObject({ updateStatus: "update_available" })
    expect(byId.get(NEWER_AGENT_ID)).toMatchObject({ updateStatus: "console_update_required" })
    expect(byId.get(SIGNALLED_AGENT_ID)).toMatchObject({ updateStatus: "console_update_required" })
    expect(byId.get(INTEGRATION_AGENT_ID)).toMatchObject({ updateStatus: null })
    expect(byId.get(HOME_AGENT_ID)).toMatchObject({ updateStatus: "unknown" })
  })

  it("filters to the caller's clients that will not run, never another tenant's", async () => {
    const body = await listed("?updateStatus=update_required")
    expect(body.data.map((agent) => agent.id)).toEqual([OUTDATED_AGENT_ID])
    expect(signalTenants.every((tenant) => tenant === HOME_TENANT_ID)).toBe(true)
  })

  it.each([
    ["console_update_required", [NEWER_AGENT_ID, SIGNALLED_AGENT_ID]],
    ["update_available", [OLDER_AGENT_ID]],
    ["up_to_date", [CURRENT_AGENT_ID]],
    ["unknown", [HOME_AGENT_ID, REVOKED_AGENT_ID, UNREPORTED_AGENT_ID]],
  ])("filters to %s clients and leaves integrations out", async (status, expected) => {
    const body = await listed(`?updateStatus=${status}`)
    expect(body.data.map((agent) => agent.id).sort()).toEqual([...expected].sort())
  })

  it("does not apply another tenant's console-update signal to this tenant's clients", async () => {
    signalsByTenant[HOME_TENANT_ID] = []
    try {
      const body = await listed("?updateStatus=console_update_required")
      expect(body.data.map((agent) => agent.id)).toEqual([NEWER_AGENT_ID])
    } finally {
      signalsByTenant[HOME_TENANT_ID] = [homeSignal]
    }
  })

  it("pages a filtered list without repeating a client", async () => {
    const first = await listed("?updateStatus=console_update_required&limit=1")
    expect(first.data).toHaveLength(1)
    expect(first.nextCursor).not.toBeNull()
    const second = await listed(`?updateStatus=console_update_required&limit=1&cursor=${first.nextCursor}`)
    expect([...first.data, ...second.data].map((agent) => agent.id).sort()).toEqual(
      [NEWER_AGENT_ID, SIGNALLED_AGENT_ID].sort(),
    )
    expect(second.nextCursor).toBeNull()
  })

  it.each([["?updateStatus=outdated"], ["?updateStatus="], ["?updateStatus=UPDATE_REQUIRED"], ["?status=update_required"]])(
    "refuses %s with 400",
    async (query) => {
      expect((await list.GET(listEvent({}, query))).status).toBe(400)
    },
  )

  it("marks the filtered list no-store", async () => {
    const response = await list.GET(listEvent({}, "?updateStatus=update_required"))
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
})
