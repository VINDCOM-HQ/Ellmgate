import { describe, it, expect, mock, beforeEach } from "bun:test"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  MEMBER_USER_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  projectRows,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"

const OWN_AGENT_ID = "a3000000-0000-4000-8000-000000000003"
const OTHER_AGENT_ID = "a4000000-0000-4000-8000-000000000004"
const FOREIGN_AGENT_ID = "a9000000-0000-4000-8000-000000000009"
const MEMBER_DB_USER_ID = "d1000000-0000-4000-8000-000000000001"
const OTHER_DB_USER_ID = "d2000000-0000-4000-8000-000000000002"
const DEPARTMENT_ID = "e1000000-0000-4000-8000-000000000001"

const access = createAccessSimulator()
const usageConditions: SQL[] = []
const usageLimits: number[] = []
let usageRows: Record<string, unknown>[] = [{ date: "2026-10-01", requestCount: 3 }]

const agentRows: Record<string, unknown>[] = [
  { id: OWN_AGENT_ID, tenantId: HOME_TENANT_ID, userId: MEMBER_DB_USER_ID },
  { id: OTHER_AGENT_ID, tenantId: HOME_TENANT_ID, userId: OTHER_DB_USER_ID },
  { id: FOREIGN_AGENT_ID, tenantId: FOREIGN_TENANT_ID, userId: OTHER_DB_USER_ID },
]

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({ ...__actualAuth, requireAuth: access.requireAuth }))

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  getMergedPermissionFlags: access.getMergedPermissionFlags,
  resolveAllowedDepartmentIds: access.resolveAllowedDepartmentIds,
}))

mock.module("#lib/server/actor-user.ts", () => ({
  resolveActorUserId: async (auth: { userId: string }) => (auth.userId === MEMBER_USER_ID ? MEMBER_DB_USER_ID : null),
}))

mock.module("#db", () => ({
  db: () => ({
    select: (projection: Record<string, unknown>) => ({
      from: () => ({
        where: (condition: SQL) => {
          if ("date" in projection) {
            usageConditions.push(condition)
            return {
              groupBy: () => ({
                orderBy: () => ({
                  limit: (count: number) => {
                    usageLimits.push(count)
                    return Promise.resolve(usageRows.slice(0, count))
                  },
                }),
              }),
            }
          }
          return {
            limit: () =>
              Promise.resolve(
                projectRows(
                  agentRows.filter((row) => rowMatches(row, condition)),
                  projection,
                ),
              ),
          }
        },
      }),
    }),
  }),
}))

const { GET } = await import("./+server")

const usageEvent = (id: string, query = "?from=2026-10-01&to=2026-10-31") =>
  routeEvent(`http://localhost/api/v1/usage/agents/${id}${query}`, {}, { id })

const renderedUsageQuery = () => new PgDialect().sqlToQuery(usageConditions.at(-1) as SQL)

describe("GET /api/v1/usage/agents/[id]", () => {
  beforeEach(() => {
    usageConditions.length = 0
    usageLimits.length = 0
    usageRows = [{ date: "2026-10-01", requestCount: 3 }]
    access.signIn(adminPrincipal())
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(usageEvent(OWN_AGENT_ID))).status).toBe(401)
  })

  it("returns 403 for a member reading another user's agent", async () => {
    access.signIn(principal())
    expect((await GET(usageEvent(OTHER_AGENT_ID))).status).toBe(403)
    expect(usageConditions).toHaveLength(0)
  })

  it("allows the owner to read their own agent", async () => {
    access.signIn(principal())
    expect((await GET(usageEvent(OWN_AGENT_ID))).status).toBe(200)
  })

  it("allows view_all_usage tenant-wide", async () => {
    access.signIn(principal({ userId: "someone-else", flags: { view_all_usage: true } }))
    expect((await GET(usageEvent(OTHER_AGENT_ID))).status).toBe(200)
    expect(renderedUsageQuery().sql).not.toContain(" in ")
  })

  it("restricts a department viewer to their department rows", async () => {
    access.signIn(
      principal({ userId: "dept-viewer", flags: { view_department_usage: true }, departmentIds: [DEPARTMENT_ID] }),
    )
    expect((await GET(usageEvent(OTHER_AGENT_ID))).status).toBe(200)
    const rendered = renderedUsageQuery()
    expect(rendered.sql).toContain('"department_id" in')
    expect(rendered.params).toContain(DEPARTMENT_ID)
  })

  it("returns 404 for a foreign-tenant agent", async () => {
    expect((await GET(usageEvent(FOREIGN_AGENT_ID))).status).toBe(404)
    expect(usageConditions).toHaveLength(0)
  })

  it("always filters usage by the caller's tenant", async () => {
    await GET(usageEvent(OWN_AGENT_ID))
    expect(renderedUsageQuery().params).toContain(HOME_TENANT_ID)
  })

  it.each([
    ["not-a-uuid", "?from=2026-10-01&to=2026-10-31"],
    [OWN_AGENT_ID, ""],
    [OWN_AGENT_ID, "?from=2026-1-1&to=2026-10-31"],
    [OWN_AGENT_ID, "?from=2026-10-31&to=2026-10-01"],
    [OWN_AGENT_ID, "?from=2025-01-01&to=2026-10-31"],
  ])("returns 400 for invalid input %s %s", async (id, query) => {
    expect((await GET(usageEvent(id, query))).status).toBe(400)
  })
})

describe("GET /api/v1/usage/agents/[id] bounded report", () => {
  beforeEach(() => {
    usageLimits.length = 0
    access.signIn(adminPrincipal())
  })

  it("answers a bounded document with the rows and truncated false", async () => {
    usageRows = [{ date: "2026-10-01", requestCount: 3 }]
    const response = await GET(usageEvent(OWN_AGENT_ID))
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { rows: usageRows, truncated: false } })
    expect(usageLimits).toEqual([5001])
  })

  it("cuts the rows at 5,000 and says so", async () => {
    usageRows = Array.from({ length: 5001 }, (_, index) => ({ date: "2026-10-01", model: `m-${index}` }))
    const body = (await (await GET(usageEvent(OWN_AGENT_ID))).json()) as {
      data: { rows: unknown[]; truncated: boolean }
    }
    expect(body.data.rows).toHaveLength(5000)
    expect(body.data.truncated).toBe(true)
  })
})
