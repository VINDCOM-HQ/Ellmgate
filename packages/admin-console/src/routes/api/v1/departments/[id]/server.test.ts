import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualDepartmentUtils from "#lib/server/department-utils.ts"
import * as actualAudit from "#lib/server/audit.ts"

const access = createAccessSimulator()
const HOME_DEPARTMENT = "d1000000-0000-4000-8000-000000000001"
const FOREIGN_DEPARTMENT = "d9000000-0000-4000-8000-000000000009"
const updates: Array<{ tenantId: string; id: string; body: Record<string, unknown> }> = []
const auditDetails: Array<Record<string, unknown> | undefined> = []

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
  assertDepartmentInTenant: async (_tenantId: string, id: string) => {
    if (id !== HOME_DEPARTMENT) throw new ApiError(404, "Department not found")
  },
}))
mock.module("#lib/server/department-utils.ts", () => ({
  ...actualDepartmentUtils,
  getDepartmentById: async (_tenantId: string, id: string) => ({ id, name: "Engineering", status: "active" }),
  updateDepartment: async (tenantId: string, id: string, body: Record<string, unknown>) => {
    updates.push({ tenantId, id, body })
    return { id, name: "Engineering", status: "active", ...body }
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (
    _auth: unknown,
    _request: unknown,
    _status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditDetails.push(options?.details)
  },
}))

const route = (await import("./+server")) as Record<string, unknown> & typeof import("./+server")

const patch = (id: string, body: unknown) =>
  route.PATCH(
    routeEvent(
      `http://localhost/api/v1/departments/${id}`,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      { id },
    ),
  )

beforeEach(() => {
  access.signIn(adminPrincipal())
  updates.length = 0
  auditDetails.length = 0
})

describe("PATCH /api/v1/departments/[id]", () => {
  it("is a partial update with no PUT handler behind the CSRF check", () => {
    expect(route.PUT).toBeUndefined()
    expect(requiresCsrfCheck(`/api/v1/departments/${HOME_DEPARTMENT}`, "PATCH")).toBe(true)
  })

  it("answers 401 without a session and 403 without manage_departments", async () => {
    access.signOut()
    expect((await patch(HOME_DEPARTMENT, { name: "Ops" })).status).toBe(401)
    access.signIn(principal())
    expect((await patch(HOME_DEPARTMENT, { name: "Ops" })).status).toBe(403)
    expect(updates).toEqual([])
  })

  it("answers 404 for a department in another tenant", async () => {
    expect((await patch(FOREIGN_DEPARTMENT, { name: "Ops" })).status).toBe(404)
    expect(updates).toEqual([])
  })

  it("answers 400 to an invalid update", async () => {
    expect((await patch(HOME_DEPARTMENT, { status: "exploded" })).status).toBe(400)
  })

  it("answers the updated department in a data envelope", async () => {
    const response = await patch(HOME_DEPARTMENT, { name: "Ops" })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { id: HOME_DEPARTMENT, name: "Ops" } })
    expect(updates).toEqual([{ tenantId: HOME_TENANT_ID, id: HOME_DEPARTMENT, body: { name: "Ops" } }])
    expect(auditDetails[0]).toEqual({
      resource: "department",
      action: "update",
      departmentId: HOME_DEPARTMENT,
      change: { v: 1, fields: ["name"], masked: [] },
    })
    expect(JSON.stringify(auditDetails[0])).not.toContain("Ops")
  })
})
