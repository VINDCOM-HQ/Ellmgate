import { describe, it, expect, mock, beforeEach } from "bun:test"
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

const HOME_ROLE_ID = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE_ID = "c9000000-0000-4000-8000-000000000009"

const access = createAccessSimulator()

const roleRows: Record<string, unknown>[] = [
  { id: HOME_ROLE_ID, tenantId: HOME_TENANT_ID, name: "Developer", permissions: { use_agent: true } },
  { id: FOREIGN_ROLE_ID, tenantId: FOREIGN_TENANT_ID, name: "Foreign", permissions: { manage_admin_roles: true } },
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
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publish: async () => undefined } }))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (condition: SQL) => {
          const matches = roleRows.filter((row) => rowMatches(row, condition))
          return Object.assign(Promise.resolve(matches), { limit: () => Promise.resolve(matches) })
        },
      }),
    }),
  }),
}))

const list = await import("./+server")
const detail = await import("./[id]/+server")

const listEvent = () => routeEvent("http://localhost/api/v1/roles")
const detailEvent = (id: string) => routeEvent(`http://localhost/api/v1/roles/${id}`, {}, { id })

describe("GET /api/v1/roles", () => {
  beforeEach(() => access.signIn(adminPrincipal()))

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await list.GET(listEvent())).status).toBe(401)
  })

  it("returns 403 for a member without a role directory permission", async () => {
    access.signIn(principal({ flags: { use_agent: true, use_tools: true } }))
    expect((await list.GET(listEvent())).status).toBe(403)
  })

  it.each([
    { manage_roles: true },
    { manage_policies: true },
    { manage_departments: true },
    { view_all_usage: true },
    { view_configuration: true },
  ])("allows the picker audience %p", async (flags) => {
    access.signIn(principal({ flags }))
    expect((await list.GET(listEvent())).status).toBe(200)
  })

  it("refuses an app account whose roles carry a directory permission but not console_access", async () => {
    access.signIn(principal({ flags: { manage_roles: true, manage_admin_roles: true }, appOnly: true }))
    const response = await list.GET(listEvent())
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("console_access_required")
  })

  it("does not list every role to someone who can only see their department's usage", async () => {
    access.signIn(principal({ flags: { view_department_usage: true } }))
    expect((await list.GET(listEvent())).status).toBe(403)
    expect((await detail.GET(detailEvent(HOME_ROLE_ID))).status).toBe(403)
  })

  it("returns only the caller's tenant roles", async () => {
    const body = (await (await list.GET(listEvent())).json()) as { data: Array<{ id: string }> }
    expect(body.data.map((row) => row.id)).toEqual([HOME_ROLE_ID])
  })
})

describe("GET /api/v1/roles/[id]", () => {
  beforeEach(() => access.signIn(principal({ flags: { manage_roles: true } })))

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await detail.GET(detailEvent(HOME_ROLE_ID))).status).toBe(401)
  })

  it("returns 403 for a member", async () => {
    access.signIn(principal())
    expect((await detail.GET(detailEvent(HOME_ROLE_ID))).status).toBe(403)
  })

  it("returns 400 for a non-UUID id", async () => {
    expect((await detail.GET(detailEvent("admin"))).status).toBe(400)
  })

  it("returns 404 for a foreign-tenant role", async () => {
    expect((await detail.GET(detailEvent(FOREIGN_ROLE_ID))).status).toBe(404)
  })

  it("returns the home role and keeps it out of shared caches", async () => {
    const response = await detail.GET(detailEvent(HOME_ROLE_ID))
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
})
