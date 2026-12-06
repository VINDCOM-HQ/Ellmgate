import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const DEPT_ID = "b0000000-0000-1000-8000-000000000002"

let authResult: { tenantId: string; userId: string; roles: string[] } | Error
let permissionFlags: Record<string, boolean>
let departmentRows: Array<Record<string, unknown>>

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authResult instanceof Error) throw authResult
    return authResult
  },
}))

import * as __actual_department_auth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actual_department_auth,
  requireAnyPermission: async (request: Request, permissions: string[]) => {
    if (authResult instanceof Error) throw authResult
    if (permissionFlags.admin) return authResult
    if (permissions.some((p) => permissionFlags[p])) return authResult
    throw new ApiError(403, "Insufficient permissions")
  },
  requirePermission: async (request: Request, permission: string) => {
    if (authResult instanceof Error) throw authResult
    if (permissionFlags.admin || permissionFlags[permission]) return authResult
    throw new ApiError(403, `Insufficient permissions: ${permission} required`)
  },
  assertDepartmentInTenant: async (tenantId: string, departmentId: string) => {
    const found = departmentRows.some((row) => row.id === departmentId && row.tenantId === tenantId)
    if (!found) throw new ApiError(404, "Department not found")
  },
  resolveAllowedDepartmentIds: async () => null,
  getMergedPermissionFlags: async () => permissionFlags,
}))

mock.module("#lib/server/department-utils.ts", () => ({
  listDepartments: async () => departmentRows,
  createDepartment: async (_tenantId: string, input: Record<string, unknown>) => ({
    id: DEPT_ID,
    tenantId: TENANT,
    status: "active",
    path: `/${DEPT_ID}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...input,
  }),
  getDepartmentById: async (tenantId: string, id: string) =>
    departmentRows.find((row) => row.id === id && row.tenantId === tenantId) ?? null,
  updateDepartment: async (tenantId: string, id: string, input: Record<string, unknown>) => ({
    ...(departmentRows.find((row) => row.id === id) ?? {}),
    ...input,
    id,
    tenantId,
  }),
  archiveDepartment: async (tenantId: string, id: string) => ({
    id,
    tenantId,
    status: "archived",
  }),
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async () => undefined,
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  parseBody: async (request: Request, schema: { parse: (v: unknown) => unknown }) => {
    const raw = await request.json()
    return schema.parse(raw)
  },
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "error" }), {
      status,
      headers: { "content-type": "application/json" },
    })
  },
}))

const { GET, POST } = await import("./+server")

describe("GET /api/v1/departments", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT, userId: "user-1", roles: [] }
    permissionFlags = { manage_departments: true }
    departmentRows = [
      {
        id: DEPT_ID,
        tenantId: TENANT,
        name: "Engineering",
        code: "ENG",
        costCentre: "CC-100",
        status: "active",
      },
    ]
  })

  it("returns 401 without auth", async () => {
    authResult = new ApiError(401, "Unauthorized")
    const res = await GET({
      request: new Request("http://localhost/api/v1/departments"),
      url: new URL("http://localhost/api/v1/departments"),
    } as never)
    expect(res.status).toBe(401)
  })

  it("returns 403 without permission", async () => {
    permissionFlags = {}
    const res = await GET({
      request: new Request("http://localhost/api/v1/departments"),
      url: new URL("http://localhost/api/v1/departments"),
    } as never)
    expect(res.status).toBe(403)
  })

  it.each([["manage_admin_roles"], ["manage_role_assignments"]])(
    "lets a role writer holding %s list departments to pick a role's usage scope",
    async (permission) => {
      permissionFlags = { [permission]: true }
      const res = await GET({
        request: new Request("http://localhost/api/v1/departments"),
        url: new URL("http://localhost/api/v1/departments"),
      } as never)
      expect(res.status).toBe(200)
    },
  )

  it("lists departments for authorized caller", async () => {
    const res = await GET({
      request: new Request("http://localhost/api/v1/departments"),
      url: new URL("http://localhost/api/v1/departments"),
    } as never)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toHaveLength(1)
    expect(body.data[0].code).toBe("ENG")
  })
})

describe("POST /api/v1/departments", () => {
  beforeEach(() => {
    authResult = { tenantId: TENANT, userId: "user-1", roles: [] }
    permissionFlags = { manage_departments: true }
    departmentRows = []
  })

  it("returns 403 without manage_departments", async () => {
    permissionFlags = { view_all_usage: true }
    const res = await POST({
      request: new Request("http://localhost/api/v1/departments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Finance", code: "FIN", costCentre: "CC-200" }),
      }),
    } as never)
    expect(res.status).toBe(403)
  })

  it("creates department with valid input", async () => {
    const res = await POST({
      request: new Request("http://localhost/api/v1/departments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Finance", code: "FIN", costCentre: "CC-200" }),
      }),
    } as never)
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data.code).toBe("FIN")
  })
})
