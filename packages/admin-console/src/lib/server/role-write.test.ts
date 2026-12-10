import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { ApiError } from "./api-utils"
import {
  assertAssigneesMatchApplicability,
  composeRolePermissions,
  isUniqueViolation,
  roleFlags,
  roleWriteFields,
  storedAdvisorPolicy,
  storedDepartmentScopeId,
  storedEffortPolicy,
  updatedRolePermissions,
} from "./role-write"

const UUID_A = "a1b2c3d4-e5f6-4789-abcd-ef1234567890"
const POLICY = { maxEffort: "medium", defaultEffort: "low", allowAuto: false } as const

describe("roleWriteFields", () => {
  it("rejects effortPolicy smuggled in as a permission flag", () => {
    expect(roleWriteFields.permissions.safeParse({ effortPolicy: true }).success).toBe(false)
    expect(roleWriteFields.permissions.safeParse({ view_fleet: true }).success).toBe(true)
  })

  it("rejects nested permission objects", () => {
    expect(roleWriteFields.permissions.safeParse({ tools: { bash: "deny" } }).success).toBe(false)
  })

  it("requires unique UUID user IDs, at most 500", () => {
    expect(roleWriteFields.assignedUserIds.safeParse([UUID_A]).success).toBe(true)
    expect(roleWriteFields.assignedUserIds.safeParse([UUID_A, UUID_A]).success).toBe(false)
    expect(roleWriteFields.assignedUserIds.safeParse(["not-a-uuid"]).success).toBe(false)
    expect(roleWriteFields.assignedUserIds.safeParse(Array.from({ length: 501 }, () => UUID_A)).success).toBe(false)
  })

  it("validates the effort policy and allows null to clear it", () => {
    expect(roleWriteFields.effortPolicy.safeParse(POLICY).success).toBe(true)
    expect(roleWriteFields.effortPolicy.safeParse(null).success).toBe(true)
    expect(roleWriteFields.effortPolicy.safeParse({ maxEffort: "huge" }).success).toBe(false)
  })

  it("trims and requires a role name", () => {
    expect(z.object({ name: roleWriteFields.name }).parse({ name: "  Ops " })).toEqual({ name: "Ops" })
    expect(roleWriteFields.name.safeParse("   ").success).toBe(false)
  })
})

describe("roleFlags and storedEffortPolicy", () => {
  const stored = { admin: true, view_fleet: false, effortPolicy: POLICY, legacy: { a: 1 } }

  it("keeps only boolean flags", () => {
    expect(roleFlags(stored)).toEqual({ admin: true, view_fleet: false })
    expect(roleFlags(null)).toEqual({})
  })

  it("reads a valid stored effort policy and ignores a malformed one", () => {
    expect(storedEffortPolicy(stored)).toEqual(POLICY)
    expect(storedEffortPolicy({ effortPolicy: { maxEffort: "huge" } })).toBeNull()
    expect(storedEffortPolicy(undefined)).toBeNull()
  })
})

describe("composeRolePermissions", () => {
  it("stores the effort policy beside the flags", () => {
    expect(composeRolePermissions({ view_fleet: true }, { effortPolicy: POLICY })).toEqual({
      view_fleet: true,
      effortPolicy: POLICY,
    })
  })

  it("omits the effort policy when it is null", () => {
    expect(composeRolePermissions({ view_fleet: true }, { effortPolicy: null })).toEqual({ view_fleet: true })
  })
})

describe("department scope", () => {
  it("accepts a department id or null, and nothing else", () => {
    expect(roleWriteFields.departmentScopeId.safeParse(UUID_A).success).toBe(true)
    expect(roleWriteFields.departmentScopeId.safeParse(null).success).toBe(true)
    expect(roleWriteFields.departmentScopeId.safeParse("finance").success).toBe(false)
    expect(roleWriteFields.departmentScopeId.safeParse("").success).toBe(false)
  })

  it("rejects the scope smuggled in as a permission flag", () => {
    expect(roleWriteFields.permissions.safeParse({ department_scope_id: true }).success).toBe(false)
  })

  it("reads a stored scope and ignores a malformed one", () => {
    expect(storedDepartmentScopeId({ department_scope_id: UUID_A })).toBe(UUID_A)
    expect(storedDepartmentScopeId({ department_scope_id: "" })).toBeNull()
    expect(storedDepartmentScopeId({ department_scope_id: 7 })).toBeNull()
    expect(storedDepartmentScopeId(null)).toBeNull()
  })

  it("stores the scope beside the flags and omits it when null", () => {
    expect(composeRolePermissions({ view_department_usage: true }, { departmentScopeId: UUID_A })).toEqual({
      view_department_usage: true,
      department_scope_id: UUID_A,
    })
    expect(composeRolePermissions({ view_department_usage: true }, { departmentScopeId: null })).toEqual({
      view_department_usage: true,
    })
  })
})

describe("updatedRolePermissions", () => {
  const current = { view_department_usage: true, effortPolicy: POLICY, department_scope_id: UUID_A }

  it("changes nothing when the update carries no permission fields", () => {
    expect(updatedRolePermissions({}, current)).toBeUndefined()
  })

  it("keeps the stored scope and effort policy when only the flags change", () => {
    expect(updatedRolePermissions({ permissions: { export_chargeback: true } }, current)).toEqual({
      export_chargeback: true,
      effortPolicy: POLICY,
      department_scope_id: UUID_A,
    })
  })

  it("sets and clears the scope on its own", () => {
    const other = "b1b2c3d4-e5f6-4789-abcd-ef1234567890"
    expect(updatedRolePermissions({ departmentScopeId: other }, current)).toEqual({
      view_department_usage: true,
      effortPolicy: POLICY,
      department_scope_id: other,
    })
    expect(updatedRolePermissions({ departmentScopeId: null }, current)).toEqual({
      view_department_usage: true,
      effortPolicy: POLICY,
    })
  })
})

describe("assertAssigneesMatchApplicability", () => {
  it("only accepts picked users for a specific-users role", () => {
    expect(() => assertAssigneesMatchApplicability("explicit_subjects", [UUID_A])).not.toThrow()
    expect(() => assertAssigneesMatchApplicability("tenant_default", undefined)).not.toThrow()
    expect(() => assertAssigneesMatchApplicability("tenant_default", [])).toThrow(ApiError)
    try {
      assertAssigneesMatchApplicability("tenant_default", [])
    } catch (error) {
      expect(error).toMatchObject({
        status: 400,
        code: "invalid_request",
        details: { issues: [{ path: "applicability" }] },
      })
    }
  })
})

describe("isUniqueViolation", () => {
  it("recognises the postgres unique violation code directly or as a cause", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true)
    expect(isUniqueViolation({ cause: { code: "23505" } })).toBe(true)
    expect(isUniqueViolation(new Error("other"))).toBe(false)
    expect(isUniqueViolation(null)).toBe(false)
  })
})

describe("advisor policy", () => {
  const OVERRIDE = { sensitivity: "permissive", additionalSafeCategories: ["dev_tools"] } as const

  it("accepts a valid override or null and refuses unknown fields or values", () => {
    expect(roleWriteFields.advisorPolicy.safeParse(OVERRIDE).success).toBe(true)
    expect(roleWriteFields.advisorPolicy.safeParse(null).success).toBe(true)
    expect(roleWriteFields.advisorPolicy.safeParse({ sensitivity: "off" }).success).toBe(false)
    expect(roleWriteFields.advisorPolicy.safeParse({ sensitivity: "strict", extra: 1 }).success).toBe(false)
    expect(roleWriteFields.permissions.safeParse({ advisorPolicy: true }).success).toBe(false)
  })

  it("keeps a stored override when only the flags change and clears it with null", () => {
    const current = { view_fleet: true, advisorPolicy: OVERRIDE }
    expect(storedAdvisorPolicy(current)).toEqual(OVERRIDE)
    expect(storedAdvisorPolicy({ advisorPolicy: { sensitivity: "off" } })).toBeNull()
    expect(updatedRolePermissions({ permissions: { use_agent: true } }, current)).toEqual({
      use_agent: true,
      advisorPolicy: OVERRIDE,
    })
    expect(updatedRolePermissions({ advisorPolicy: null }, current)).toEqual({ view_fleet: true })
  })
})
