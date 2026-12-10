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
import { describeItemReadSemantics } from "#lib/server/item-read-semantics.test-support.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"

const access = createAccessSimulator()
const HOME_LIMIT = "11111111-0000-4000-8000-000000000001"
const FOREIGN_LIMIT = "99999999-0000-4000-8000-000000000009"

const tables = {
  token_limit: [
    {
      id: HOME_LIMIT,
      tenantId: HOME_TENANT_ID,
      name: "Monthly cap",
      target: "global",
      roleId: null,
      departmentId: null,
      period: "monthly",
      limitType: "tokens",
      maxTokens: 1000,
      maxCostMicroCents: null,
      startsAt: new Date("2026-10-01T00:00:00.000Z"),
      endsAt: new Date("2026-12-01T00:00:00.000Z"),
      enabled: true,
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
      updatedAt: new Date("2026-10-01T00:00:00.000Z"),
    },
    { id: FOREIGN_LIMIT, tenantId: FOREIGN_TENANT_ID, name: "Foreign cap" },
  ],
}
const fake = createFakeDb(tables)
const audits: Array<{ status: number; options: Record<string, unknown> }> = []

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: unknown, status: number, options: Record<string, unknown>) => {
    audits.push({ status, options })
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => undefined } }))
mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
  resolveAllowedDepartmentIds: access.resolveAllowedDepartmentIds,
}))

const route = await import("./+server")
const { PATCH, PUT, DELETE } = route

describeItemReadSemantics({
  route,
  access,
  homeId: HOME_LIMIT,
  foreignId: FOREIGN_LIMIT,
  collection: "token-limits",
  reader: () => principal({ flags: { view_all_usage: true } }),
  malformedIdStatus: 404,
  checkItem: (item) => expect(item.maxTokens).toBe(1000),
})

function patch(id: string, body: unknown) {
  return PATCH(
    routeEvent(
      `http://localhost/api/v1/token-limits/${id}`,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      { id },
    ),
  )
}

describe("PATCH /api/v1/token-limits/:id", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    audits.length = 0
    fake.writes.length = 0
  })

  it("is a partial update with no PUT handler", () => {
    expect(PUT).toBeUndefined()
  })

  it("requires a CSRF token for PATCH and DELETE", () => {
    expect(requiresCsrfCheck(`/api/v1/token-limits/${HOME_LIMIT}`, "PATCH")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/token-limits/${HOME_LIMIT}`, "DELETE")).toBe(true)
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await patch(HOME_LIMIT, { name: "x" })).status).toBe(401)
  })

  it("returns 403 for a usage viewer", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    expect((await patch(HOME_LIMIT, { name: "x" })).status).toBe(403)
  })

  it("returns 404 for a foreign-tenant limit (IDOR negative control)", async () => {
    expect((await patch(FOREIGN_LIMIT, { name: "x" })).status).toBe(404)
    expect(fake.writes).toHaveLength(0)
  })

  it("returns 404 for a non-UUID id", async () => {
    expect((await patch("not-a-uuid", { name: "x" })).status).toBe(404)
  })

  it("clears the end date when null is sent and audits the changed field", async () => {
    const res = await patch(HOME_LIMIT, { endsAt: null })
    expect(res.status).toBe(200)
    const update = fake.writes.find((write) => write.op === "update")
    expect((update?.values as { endsAt: unknown }).endsAt).toBeNull()
    expect(audits[0]?.options).toMatchObject({
      resource: "token_limit",
      resourceId: HOME_LIMIT,
      forceLog: true,
      details: { change: { v: 1, fields: ["endsAt"], masked: [] } },
    })
  })

  it("rejects a type switch without the matching maximum", async () => {
    expect((await patch(HOME_LIMIT, { limitType: "cost" })).status).toBe(400)
  })

  it("rejects unknown fields such as tenantId", async () => {
    expect((await patch(HOME_LIMIT, { tenantId: FOREIGN_TENANT_ID })).status).toBe(400)
  })
})

describe("DELETE /api/v1/token-limits/:id", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    audits.length = 0
  })

  it("returns 404 for a foreign-tenant limit", async () => {
    const res = await DELETE(
      routeEvent(`http://localhost/api/v1/token-limits/${FOREIGN_LIMIT}`, { method: "DELETE" }, { id: FOREIGN_LIMIT }),
    )
    expect(res.status).toBe(404)
  })

  it("audits the deleted limit", async () => {
    const res = await DELETE(
      routeEvent(`http://localhost/api/v1/token-limits/${HOME_LIMIT}`, { method: "DELETE" }, { id: HOME_LIMIT }),
    )
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(audits[0]?.options).toMatchObject({
      resource: "token_limit",
      resourceId: HOME_LIMIT,
      details: { change: expect.objectContaining({ v: 1, fields: expect.arrayContaining(["maxTokens"]) }) },
    })
  })
})

describe("GET /api/v1/token-limits/:id department scope", () => {
  it("answers 404 to a department usage viewer for a limit outside their departments", async () => {
    access.signIn(
      principal({ flags: { view_department_usage: true }, departmentIds: ["d1000000-0000-4000-8000-000000000001"] }),
    )
    const response = await route.GET(
      routeEvent(`http://localhost/api/v1/token-limits/${HOME_LIMIT}`, { method: "GET" }, { id: HOME_LIMIT }),
    )
    expect(response.status).toBe(404)
  })
})
