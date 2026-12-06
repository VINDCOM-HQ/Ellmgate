import { describe, it, expect, mock, beforeEach } from "bun:test"
import type { SQL } from "drizzle-orm"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  MEMBER_USER_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const captured: { limit?: number; conditions: string[] } = { conditions: [] }

function stringsIn(value: unknown, seen: Set<unknown> = new Set()): string[] {
  if (typeof value === "string") return [value]
  if (value === null || typeof value !== "object" || seen.has(value)) return []
  seen.add(value)
  return Object.values(value).flatMap((child) => stringsIn(child, seen))
}

const auditRows: Record<string, unknown>[] = [
  {
    id: "a1000000-0000-4000-8000-000000000001",
    tenantId: HOME_TENANT_ID,
    action: "update",
    resource: "role",
    actorId: HOME_TENANT_ID,
    actorEmail: "admin@corp.example",
    position: "2026-11-01T00:00:02.000001Z",
  },
  {
    id: "a2000000-0000-4000-8000-000000000002",
    tenantId: HOME_TENANT_ID,
    action: "agent.tool_call.denied",
    resource: "agent_pep",
    actorId: MEMBER_USER_ID,
    actorEmail: "member@corp.example",
    position: "2026-11-01T00:00:01.000001Z",
  },
  {
    id: "a9000000-0000-4000-8000-000000000009",
    tenantId: FOREIGN_TENANT_ID,
    action: "delete",
    resource: "user",
    position: "2026-11-01T00:00:03.000001Z",
  },
]

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))

const audits: { status: number; options: Record<string, unknown> | undefined }[] = []
const licenceChecks: string[] = []

mock.module("#lib/server/observability-license.ts", () => ({
  requireAuditTrailLicense: async () => {
    licenceChecks.push("auditTrail")
    throw new Error("the audit list must not need the auditTrail licence")
  },
  isAuditTrailLicensed: async () => false,
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    audits.push({ status, options })
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (condition: SQL) => ({
          orderBy: () => ({
            limit: (limit: number) => {
              captured.limit = limit
              captured.conditions.push(stringsIn(condition).join(" "))
              return Promise.resolve(auditRows.filter((row) => rowMatches(row, condition)).slice(0, limit))
            },
          }),
        }),
      }),
    }),
  }),
}))

const routeModule = await import("./+server")
const { GET } = routeModule

const listEvent = (query = "") => routeEvent(`http://localhost/api/v1/audit-trail${query}`)

describe("GET /api/v1/audit-trail", () => {
  beforeEach(() => {
    captured.limit = undefined
    captured.conditions = []
    audits.length = 0
    licenceChecks.length = 0
    access.signIn(adminPrincipal())
  })

  it("lists audit events on Community, with no auditTrail licence", async () => {
    const response = await GET(listEvent())
    expect(response.status).toBe(200)
    expect(licenceChecks).toEqual([])
  })

  it("answers with no-store", async () => {
    expect((await GET(listEvent())).headers.get("cache-control")).toBe("no-store")
  })

  it("names the source of every event", async () => {
    const body = (await (await GET(listEvent())).json()) as { data: Array<{ id: string; source: string }> }
    expect(body.data.map((row) => row.source)).toEqual(["admin", "device"])
  })

  it("shows an old row recorded under the tenant id by its email, never the tenant id", async () => {
    const body = (await (await GET(listEvent())).json()) as {
      data: Array<{ id: string; actor: { id: string | null; label: string } }>
    }
    expect(body.data.map((row) => row.actor)).toEqual([
      { id: null, label: "admin@corp.example" },
      { id: MEMBER_USER_ID, label: "member@corp.example" },
    ])
  })

  it("audits every read with the filters used and never the actor searched for", async () => {
    await GET(listEvent("?source=device&actor=member%40corp.example&action=agent."))
    expect(audits).toEqual([
      {
        status: 200,
        options: {
          forceLog: true,
          resource: "audit_trail",
          action: "read",
          details: { filters: ["action", "actor", "source"], source: "device", action: "agent." },
        },
      },
    ])
  })

  it("does not audit a refused read", async () => {
    access.signIn(principal({ flags: { view_observability_dashboards: true } }))
    await GET(listEvent())
    expect(audits).toEqual([])
  })

  it("passes the time, actor, action and source filters to the query", async () => {
    await GET(
      listEvent(
        "?from=2026-11-01T00%3A00%3A00Z&to=2026-11-02T00%3A00%3A00Z&actor=admin%40corp.example&action=gateway.&source=gateway",
      ),
    )
    const condition = captured.conditions.at(-1) ?? ""
    expect(condition).toContain("%admin@corp.example%")
    expect(condition).toContain("gateway.%")
    expect(condition).toContain(HOME_TENANT_ID)
  })

  it.each([
    "?from=yesterday",
    "?to=2026-11-01",
    "?from=2026-11-02T00%3A00%3A00Z&to=2026-11-01T00%3A00%3A00Z",
    "?source=bot",
    "?action=gateway%25",
    "?actor=",
    `?tenantId=${FOREIGN_TENANT_ID}`,
  ])("returns 400 for an invalid filter %s", async (query) => {
    expect((await GET(listEvent(query))).status).toBe(400)
    expect(audits).toEqual([])
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(listEvent())).status).toBe(401)
  })

  it("returns 403 for a member without view_audit_trail", async () => {
    access.signIn(principal({ flags: { view_observability_dashboards: true } }))
    expect((await GET(listEvent())).status).toBe(403)
  })

  it("allows a holder of view_audit_trail", async () => {
    access.signIn(principal({ flags: { view_audit_trail: true } }))
    expect((await GET(listEvent())).status).toBe(200)
  })

  it("never returns entries from a foreign tenant", async () => {
    const body = (await (await GET(listEvent())).json()) as { data: Array<{ id: string }>; nextCursor: null }
    expect(body.data.map((row) => row.id)).toEqual([
      "a1000000-0000-4000-8000-000000000001",
      "a2000000-0000-4000-8000-000000000002",
    ])
    expect(body.nextCursor).toBeNull()
  })

  it("pages by cursor with one look-ahead row and hides the position column", async () => {
    await GET(listEvent())
    expect(captured.limit).toBe(201)
    const first = (await (await GET(listEvent("?limit=1"))).json()) as {
      data: Array<Record<string, unknown>>
      nextCursor: string | null
    }
    expect(first.data).toHaveLength(1)
    expect(first.data[0]).not.toHaveProperty("position")
    expect(first.nextCursor).toEqual(expect.any(String))
    await GET(listEvent(`?limit=1&cursor=${first.nextCursor}`))
    expect(captured.conditions.at(-1)).toContain("2026-11-01T00:00:02.000001Z")
  })

  it.each([
    "?limit=abc",
    "?limit=0",
    "?limit=1001",
    "?limit=1.5",
    "?offset=40",
    "?cursor=%21%21",
    "?cursor=eyJ2IjoxLCJrIjoiYXVkaXQtdHJhaWwiLCJwIjpbIm5vdC1hLXRpbWUiLCJ4Il19",
  ])("returns 400 for invalid paging %s", async (query) => {
    expect((await GET(listEvent(query))).status).toBe(400)
  })

  it("no longer accepts forged audit events over POST", () => {
    expect("POST" in routeModule).toBe(false)
  })
})
