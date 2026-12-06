import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualAudit from "#lib/server/audit.ts"

const access = createAccessSimulator()
const HOME_USER = "e1000000-0000-4000-8000-000000000001"
const FOREIGN_USER = "e9000000-0000-4000-8000-000000000009"
const HOME_DEPARTMENT = "d1000000-0000-4000-8000-000000000001"
const FOREIGN_DEPARTMENT = "d9000000-0000-4000-8000-000000000009"
const userTenants = new Map([
  [HOME_USER, HOME_TENANT_ID],
  [FOREIGN_USER, FOREIGN_TENANT_ID],
])
const departmentTenants = new Map([
  [HOME_DEPARTMENT, HOME_TENANT_ID],
  [FOREIGN_DEPARTMENT, FOREIGN_TENANT_ID],
])
const assignments: Array<{ tenantId: string; userId: string; departmentId: string }> = []
const audits: number[] = []

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: unknown, status: number) => {
    audits.push(status)
  },
}))
mock.module("#lib/server/department-utils.ts", () => ({
  listUserMemberships: async () => [],
  assignPrimaryDepartment: async (input: { tenantId: string; userId: string; departmentId: string }) => {
    if (departmentTenants.get(input.departmentId) !== input.tenantId) {
      throw new ApiError(400, "Department not found or archived")
    }
    if (userTenants.get(input.userId) !== input.tenantId) throw new ApiError(404, "User not found")
    assignments.push({ tenantId: input.tenantId, userId: input.userId, departmentId: input.departmentId })
    return { userId: input.userId, departmentId: input.departmentId, isPrimary: true }
  },
}))

const { PATCH, PUT } = await import("./+server")

const patch = (userId: string, body: unknown) =>
  PATCH(
    routeEvent(
      `http://localhost/api/v1/users/${userId}/departments`,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      { id: userId },
    ),
  )

describe("PATCH /api/v1/users/:id/departments", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    assignments.length = 0
    audits.length = 0
  })

  it("replaces PUT with PATCH", () => {
    expect(PUT).toBeUndefined()
  })

  it("is CSRF-checked for cookie sessions", () => {
    expect(requiresCsrfCheck(`/api/v1/users/${HOME_USER}/departments`, "PATCH")).toBe(true)
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await patch(HOME_USER, { departmentId: HOME_DEPARTMENT })).status).toBe(401)
    expect(assignments).toEqual([])
  })

  it("answers 403 to a user without manage_departments, even with a usage permission", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    expect((await patch(HOME_USER, { departmentId: HOME_DEPARTMENT })).status).toBe(403)
    expect(assignments).toEqual([])
  })

  it("answers 404 for another tenant's user (IDOR negative control)", async () => {
    expect((await patch(FOREIGN_USER, { departmentId: HOME_DEPARTMENT })).status).toBe(404)
    expect(assignments).toEqual([])
  })

  it("refuses another tenant's department", async () => {
    expect((await patch(HOME_USER, { departmentId: FOREIGN_DEPARTMENT })).status).toBe(400)
    expect(assignments).toEqual([])
  })

  it("answers 400 for a department id that is not a UUID", async () => {
    expect((await patch(HOME_USER, { departmentId: "finance" })).status).toBe(400)
    expect(assignments).toEqual([])
  })

  it("answers 400 for a user id that is not a UUID", async () => {
    expect((await patch("alice", { departmentId: HOME_DEPARTMENT })).status).toBe(400)
    expect(assignments).toEqual([])
  })

  it("assigns the primary department and audits it", async () => {
    const response = await patch(HOME_USER, { departmentId: HOME_DEPARTMENT })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toMatchObject({ userId: HOME_USER, departmentId: HOME_DEPARTMENT })
    expect(assignments).toEqual([{ tenantId: HOME_TENANT_ID, userId: HOME_USER, departmentId: HOME_DEPARTMENT }])
    expect(audits).toEqual([200])
  })
})
