import { describe, expect, it, mock } from "bun:test"
import * as actualDepartmentUtils from "./department-utils"

const TENANT = "11111111-0000-4000-8000-000000000001"
const ACTIVE = "22222222-0000-4000-8000-000000000002"
const ARCHIVED = "33333333-0000-4000-8000-000000000003"
const lookups: Array<[string, string]> = []

mock.module("./department-utils", () => ({
  ...actualDepartmentUtils,
  getDepartmentById: async (tenantId: string, departmentId: string) => {
    lookups.push([tenantId, departmentId])
    if (departmentId === ACTIVE) return { id: ACTIVE, tenantId, status: "active" }
    if (departmentId === ARCHIVED) return { id: ARCHIVED, tenantId, status: "archived" }
    return null
  },
}))

const { assertDepartmentScopeInTenant, assertScopeFitsFlags } = await import("./role-write")

describe("assertDepartmentScopeInTenant", () => {
  it("accepts an active department in the caller's tenant", async () => {
    await expect(assertDepartmentScopeInTenant(TENANT, ACTIVE)).resolves.toBeUndefined()
    expect(lookups.at(-1)).toEqual([TENANT, ACTIVE])
  })

  it("accepts no scope without a lookup", async () => {
    const before = lookups.length
    await expect(assertDepartmentScopeInTenant(TENANT, null)).resolves.toBeUndefined()
    await expect(assertDepartmentScopeInTenant(TENANT, undefined)).resolves.toBeUndefined()
    expect(lookups.length).toBe(before)
  })

  it("refuses a department that is archived or outside the tenant with a 400", async () => {
    for (const id of [ARCHIVED, "44444444-0000-4000-8000-000000000004"]) {
      await expect(assertDepartmentScopeInTenant(TENANT, id)).rejects.toMatchObject({
        status: 400,
        details: { issues: [{ path: "departmentScopeId" }] },
      })
    }
  })
})

describe("assertScopeFitsFlags", () => {
  it("refuses a scope on a role that grants no department-scoped permission", () => {
    expect(() => assertScopeFitsFlags({ department_scope_id: ACTIVE })).toThrow()
    expect(() => assertScopeFitsFlags({ use_agent: true, department_scope_id: ACTIVE })).toThrow()
  })

  it("accepts a scope next to View department usage or Export chargeback, and no scope at all", () => {
    expect(() => assertScopeFitsFlags({ view_department_usage: true, department_scope_id: ACTIVE })).not.toThrow()
    expect(() => assertScopeFitsFlags({ export_chargeback: true, department_scope_id: ACTIVE })).not.toThrow()
    expect(() => assertScopeFitsFlags({ use_agent: true })).not.toThrow()
    expect(() => assertScopeFitsFlags(undefined)).not.toThrow()
  })
})
