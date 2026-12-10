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
import * as actualAudit from "#lib/server/audit.ts"

const access = createAccessSimulator()
const HOME_DEPARTMENT = "d1000000-0000-4000-8000-000000000001"
const FOREIGN_DEPARTMENT = "d9000000-0000-4000-8000-000000000009"
const departmentTenants = new Map([
  [HOME_DEPARTMENT, HOME_TENANT_ID],
  [FOREIGN_DEPARTMENT, FOREIGN_TENANT_ID],
])
const lookups: string[] = []
const archived: Array<{ tenantId: string; departmentId: string }> = []
const audits: number[] = []
const auditDetails: Array<Record<string, unknown> | undefined> = []

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: access.requireAnyPermission,
  assertDepartmentInTenant: async (tenantId: string, departmentId: string) => {
    lookups.push(departmentId)
    if (departmentTenants.get(departmentId) !== tenantId) throw new ApiError(404, "Department not found")
  },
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
mock.module("#lib/server/department-utils.ts", () => ({
  getDepartmentById: async (_tenantId: string, departmentId: string) => ({ id: departmentId, status: "active" }),
  archiveDepartment: async (tenantId: string, departmentId: string) => {
    archived.push({ tenantId, departmentId })
    return { id: departmentId, status: "archived" }
  },
}))

const { POST } = await import("./+server")

const archive = (departmentId: string) =>
  POST(
    routeEvent(
      `http://localhost/api/v1/departments/${departmentId}/archival`,
      { method: "POST" },
      { id: departmentId },
    ),
  )

describe("POST /api/v1/departments/:id/archival", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    archived.length = 0
    audits.length = 0
    auditDetails.length = 0
    lookups.length = 0
  })

  it("is CSRF-checked for cookie sessions", () => {
    expect(requiresCsrfCheck(`/api/v1/departments/${HOME_DEPARTMENT}/archival`, "POST")).toBe(true)
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await archive(HOME_DEPARTMENT)).status).toBe(401)
    expect(archived).toEqual([])
  })

  it("answers 403 to a user without manage_departments", async () => {
    access.signIn(principal({ flags: { view_department_usage: true } }))
    expect((await archive(HOME_DEPARTMENT)).status).toBe(403)
    expect(archived).toEqual([])
  })

  it("answers 404 for another tenant's department (IDOR negative control)", async () => {
    expect((await archive(FOREIGN_DEPARTMENT)).status).toBe(404)
    expect(archived).toEqual([])
  })

  it("answers 400 for a department id that is not a UUID", async () => {
    expect((await archive("finance")).status).toBe(400)
    expect(lookups).toEqual([])
    expect(archived).toEqual([])
  })

  it("archives the caller's department and audits it", async () => {
    const response = await archive(HOME_DEPARTMENT)
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ id: HOME_DEPARTMENT, status: "archived" })
    expect(archived).toEqual([{ tenantId: HOME_TENANT_ID, departmentId: HOME_DEPARTMENT }])
    expect(audits).toEqual([200])
    expect(auditDetails[0]).toEqual({
      resource: "department",
      action: "archive",
      departmentId: HOME_DEPARTMENT,
      change: { v: 1, fields: ["status"], masked: [] },
    })
  })
})
