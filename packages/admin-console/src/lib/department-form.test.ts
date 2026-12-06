import { describe, expect, it } from "bun:test"
import { departmentPayload, type DepartmentForm } from "./department-form"

const PARENT = "22222222-0000-4000-8000-000000000002"

const filled: DepartmentForm = {
  name: " Engineering ",
  code: " ENG ",
  costCentre: " CC-100 ",
  glAccount: " 6100 ",
  parentDepartmentId: PARENT,
}

describe("departmentPayload", () => {
  it("creates with trimmed values and leaves empty optional values out", () => {
    expect(departmentPayload(filled, "create")).toEqual({
      name: "Engineering",
      code: "ENG",
      costCentre: "CC-100",
      glAccount: "6100",
      parentDepartmentId: PARENT,
    })
    expect(departmentPayload({ ...filled, glAccount: "  ", parentDepartmentId: "" }, "create")).toEqual({
      name: "Engineering",
      code: "ENG",
      costCentre: "CC-100",
    })
  })

  it("clears an emptied GL account and parent when editing", () => {
    expect(departmentPayload({ ...filled, glAccount: " ", parentDepartmentId: "" }, "edit")).toEqual({
      name: "Engineering",
      costCentre: "CC-100",
      glAccount: null,
      parentDepartmentId: null,
    })
  })

  it("never sends the code when editing, because it cannot change", () => {
    expect(departmentPayload(filled, "edit")).not.toHaveProperty("code")
  })
})
