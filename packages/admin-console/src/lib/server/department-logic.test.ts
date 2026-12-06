import { describe, it, expect } from "bun:test"
import {
  buildDepartmentPath,
  departmentSubtreePrefix,
  isMembershipEffectiveAt,
  parseDepartmentImportCsv,
  pathMatchesSubtree,
  selectPrimaryMembershipAt,
} from "./department-logic"

describe("department-logic", () => {
  it("builds root and nested department paths", () => {
    const rootId = "11111111-1111-1111-1111-111111111111"
    const childId = "22222222-2222-2222-2222-222222222222"
    expect(buildDepartmentPath(null, rootId)).toBe(`/${rootId}`)
    expect(buildDepartmentPath(`/${rootId}`, childId)).toBe(`/${rootId}/${childId}`)
  })

  it("selects primary membership effective at a point in time", () => {
    const at = new Date("2026-06-15T12:00:00Z")
    const older = {
      isPrimary: true,
      effectiveFrom: new Date("2026-01-01T00:00:00Z"),
      effectiveTo: new Date("2026-06-01T00:00:00Z"),
    }
    const current = {
      isPrimary: true,
      effectiveFrom: new Date("2026-06-01T00:00:00Z"),
      effectiveTo: null,
    }
    expect(selectPrimaryMembershipAt([older, current], at)?.effectiveFrom).toEqual(current.effectiveFrom)
    expect(isMembershipEffectiveAt(older, at)).toBe(false)
    expect(isMembershipEffectiveAt(current, at)).toBe(true)
  })

  it("matches department subtree paths", () => {
    const root = "/aaa"
    const child = "/aaa/bbb"
    expect(pathMatchesSubtree(child, root)).toBe(true)
    expect(pathMatchesSubtree("/bbb", root)).toBe(false)
    expect(departmentSubtreePrefix(root)).toBe("/aaa/")
  })

  it("parses department import CSV rows", () => {
    const rows = parseDepartmentImportCsv("email,department_code,effective_from\na@example.com,ENG,2026-06-01")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toEqual({
      email: "a@example.com",
      departmentCode: "ENG",
      effectiveFrom: "2026-06-01",
    })
  })
})
