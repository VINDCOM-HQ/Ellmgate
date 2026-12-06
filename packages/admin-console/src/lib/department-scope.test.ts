import { describe, expect, it } from "bun:test"
import { carriesDepartmentScope, mergedDepartmentScope, roleUsesDepartmentScope } from "./department-scope"

const FIN = "22222222-0000-4000-8000-000000000002"
const ENG = "33333333-0000-4000-8000-000000000003"

describe("mergedDepartmentScope", () => {
  it("takes the scope only from roles that grant a department-scoped permission", () => {
    expect(
      mergedDepartmentScope([
        { permissions: { department_scope_id: ENG } },
        { permissions: { view_department_usage: true, department_scope_id: FIN } },
      ]),
    ).toEqual({ departmentScopeId: FIN, departmentScopeConflict: false })
  })

  it("treats the same scope on several roles as one scope", () => {
    const role = { permissions: { export_chargeback: true, department_scope_id: FIN } }
    expect(mergedDepartmentScope([role, role])).toEqual({ departmentScopeId: FIN, departmentScopeConflict: false })
  })

  it("reports a conflict instead of picking one when roles carry different scopes", () => {
    expect(
      mergedDepartmentScope([
        { permissions: { view_department_usage: true, department_scope_id: FIN } },
        { permissions: { view_department_usage: true, department_scope_id: ENG } },
      ]),
    ).toEqual({ departmentScopeId: null, departmentScopeConflict: true })
  })

  it("has no scope when no role carries one", () => {
    expect(mergedDepartmentScope([{ permissions: { view_department_usage: true } }])).toEqual({
      departmentScopeId: null,
      departmentScopeConflict: false,
    })
  })
})

describe("carriesDepartmentScope and roleUsesDepartmentScope", () => {
  it("detects a stored scope and the permissions it narrows", () => {
    expect(carriesDepartmentScope({ department_scope_id: FIN })).toBe(true)
    expect(carriesDepartmentScope({ department_scope_id: "" })).toBe(false)
    expect(carriesDepartmentScope(null)).toBe(false)
    expect(roleUsesDepartmentScope({ export_chargeback: true })).toBe(true)
    expect(roleUsesDepartmentScope({ use_agent: true })).toBe(false)
  })
})
