import { describe, expect, it } from "bun:test"
import { Department } from "@vindcom/platform-core/schemas/department"
import { DepartmentIdpRules } from "./department-idp-rules"

const DEPARTMENT_ID = "d1000000-0000-4000-8000-000000000001"

describe("DepartmentIdpRules", () => {
  it("accepts a change to enabled or priority only, and at least one of them", () => {
    expect(DepartmentIdpRules.Update.safeParse({ enabled: false }).success).toBe(true)
    expect(DepartmentIdpRules.Update.safeParse({ priority: 0 }).success).toBe(true)
    expect(DepartmentIdpRules.Update.safeParse({ priority: DepartmentIdpRules.MAX_PRIORITY }).success).toBe(true)
    for (const body of [
      {},
      { priority: -1 },
      { priority: DepartmentIdpRules.MAX_PRIORITY + 1 },
      { priority: 2.5 },
      { enabled: "true" },
      { idpGroupId: "x" },
      { departmentId: DEPARTMENT_ID },
    ]) {
      expect(DepartmentIdpRules.Update.safeParse(body).success).toBe(false)
    }
  })

  it("caps the priority of a new rule and refuses unknown fields", () => {
    expect(DepartmentIdpRules.Create.safeParse({ departmentId: DEPARTMENT_ID, idpGroupId: "eng" }).data).toEqual({
      departmentId: DEPARTMENT_ID,
      idpGroupId: "eng",
      priority: 0,
      enabled: true,
    })
    expect(
      DepartmentIdpRules.Create.safeParse({ departmentId: DEPARTMENT_ID, idpGroupId: "eng", priority: 1_000_001 })
        .success,
    ).toBe(false)
    expect(
      DepartmentIdpRules.Create.safeParse({ departmentId: DEPARTMENT_ID, idpGroupId: "eng", tenantId: DEPARTMENT_ID })
        .success,
    ).toBe(false)
  })

  it("reads a priority typed into the console, refusing anything that is not a whole number in range", () => {
    expect(DepartmentIdpRules.priorityFromInput("3")).toBe(3)
    expect(DepartmentIdpRules.priorityFromInput(" 0 ")).toBe(0)
    for (const text of ["", "-1", "1.5", "abc", "1000001", "1e3"]) {
      expect(DepartmentIdpRules.priorityFromInput(text)).toBeNull()
    }
  })

  it("orders rules the way sign-in applies them: lowest priority first, then by group", () => {
    const rules = [
      { id: "c", priority: 2, idpGroupId: "b" },
      { id: "a", priority: 1, idpGroupId: "z" },
      { id: "b", priority: 2, idpGroupId: "a" },
    ]
    expect(DepartmentIdpRules.ordered(rules).map((rule) => rule.id)).toEqual(["a", "b", "c"])
    expect(rules.map((rule) => rule.id)).toEqual(["c", "a", "b"])
  })

  it("breaks a priority tie by group ID in code unit order, the same in every locale", () => {
    const rules = [
      { id: "lower", priority: 1, idpGroupId: "a-group" },
      { id: "upper", priority: 1, idpGroupId: "B-group" },
      { id: "accent", priority: 1, idpGroupId: "é-group" },
    ]
    const expected = ["upper", "lower", "accent"]
    expect(DepartmentIdpRules.ordered(rules).map((rule) => rule.id)).toEqual(expected)
    expect(DepartmentIdpRules.ordered([...rules].reverse()).map((rule) => rule.id)).toEqual(expected)
  })

  it("trims a new rule's group ID and refuses one that is blank or longer than the stored column", () => {
    const base = { departmentId: DEPARTMENT_ID }
    const longest = "g".repeat(Department.IDP_GROUP_ID_MAX_LENGTH)
    expect(DepartmentIdpRules.Create.parse({ ...base, idpGroupId: "  eng  " }).idpGroupId).toBe("eng")
    expect(DepartmentIdpRules.Create.safeParse({ ...base, idpGroupId: longest }).success).toBe(true)
    for (const idpGroupId of ["   ", "", `${longest}g`]) {
      expect(DepartmentIdpRules.Create.safeParse({ ...base, idpGroupId }).success).toBe(false)
    }
  })
})
