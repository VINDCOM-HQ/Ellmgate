import { describe, it, expect, mock, beforeEach } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import type { SQL } from "drizzle-orm"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()

const limitRows: Record<string, unknown>[] = [
  { id: "l1", tenantId: HOME_TENANT_ID, name: "Monthly cap", target: "global", departmentId: null },
  { id: "l2", tenantId: HOME_TENANT_ID, name: "Own department", target: "department", departmentId: "dept-a" },
  { id: "l3", tenantId: HOME_TENANT_ID, name: "Sibling department", target: "department", departmentId: "dept-b" },
  { id: "l9", tenantId: FOREIGN_TENANT_ID, name: "Foreign cap", target: "global", departmentId: null },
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
  resolveAllowedDepartmentIds: access.resolveAllowedDepartmentIds,
}))

mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publish: async () => undefined } }))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (condition: SQL) => Promise.resolve(limitRows.filter((row) => rowMatches(row, condition))),
      }),
    }),
  }),
}))

const { GET, POST } = await import("./+server")

const listEvent = () => routeEvent("http://localhost/api/v1/token-limits")

describe("GET /api/v1/token-limits", () => {
  beforeEach(() => access.signIn(adminPrincipal()))

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(listEvent())).status).toBe(401)
  })

  it("returns 403 for a member without a usage view permission", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    expect((await GET(listEvent())).status).toBe(403)
  })

  it.each([{ view_all_usage: true }, { manage_departments: true }])(
    "allows the usage page audience %p",
    async (flags) => {
      access.signIn(principal({ flags }))
      expect((await GET(listEvent())).status).toBe(200)
    },
  )

  it("returns only the caller's tenant limits", async () => {
    const body = (await (await GET(listEvent())).json()) as { data: Array<{ id: string }> }
    expect(body.data.map((row) => row.id)).toEqual(["l1", "l2", "l3"])
  })

  it("restricts department viewers to their configured subtree", async () => {
    access.signIn(principal({ flags: { view_department_usage: true }, departmentIds: ["dept-a"] }))
    const response = await GET(listEvent())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.map((row: { id: string }) => row.id)).toEqual(["l2"])
  })

  it("denies department viewers without a configured scope", async () => {
    access.signIn(principal({ flags: { view_department_usage: true } }))
    expect((await GET(listEvent())).status).toBe(403)
  })
})

describe("POST /api/v1/token-limits", () => {
  it("rejects a usage viewer with 403", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    const res = await POST(
      routeEvent("http://localhost/api/v1/token-limits", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    )
    expect(res.status).toBe(403)
  })

  it("rejects an invalid body with 400", async () => {
    access.signIn(adminPrincipal())
    const res = await POST(
      routeEvent("http://localhost/api/v1/token-limits", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "", target: "planet" }),
      }),
    )
    expect(res.status).toBe(400)
  })
})

describe("/api/v1/token-limits CSRF guard", () => {
  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck("/api/v1/token-limits", "POST")).toBe(true)
  })
})
