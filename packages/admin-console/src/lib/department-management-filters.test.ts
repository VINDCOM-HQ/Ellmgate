import { describe, expect, it } from "bun:test"
import {
  countActiveDepartmentFilters,
  defaultDepartmentListFilterState,
  filterAndSortDepartments,
  type DepartmentListFilterItem,
} from "./department-management-filters"

const baseDepartment = (overrides: Partial<DepartmentListFilterItem> = {}): DepartmentListFilterItem => ({
  id: "dept-1",
  name: "Engineering",
  code: "ENG",
  costCentre: "CC-1001",
  glAccount: "6100-ENG",
  parentDepartmentId: null,
  status: "active",
  ...overrides,
})

describe("department-management-filters", () => {
  it("counts active filters excluding defaults", () => {
    expect(countActiveDepartmentFilters(defaultDepartmentListFilterState())).toBe(0)
    expect(
      countActiveDepartmentFilters({
        ...defaultDepartmentListFilterState(),
        searchQuery: "eng",
        statusFilter: "active",
        sortBy: "code",
      }),
    ).toBe(3)
  })

  it("filters by search, status, parent, and GL account", () => {
    const departments = [
      baseDepartment(),
      baseDepartment({
        id: "dept-2",
        name: "Platform Security",
        code: "SEC",
        costCentre: "CC-2002",
        glAccount: null,
        parentDepartmentId: "dept-1",
      }),
      baseDepartment({
        id: "dept-3",
        name: "Legacy Ops",
        code: "OPS",
        costCentre: "CC-3003",
        glAccount: null,
        status: "archived",
      }),
    ]

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), statusFilter: "archived" }),
    ).toEqual([departments[2]])

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), parentFilter: "root" }),
    ).toEqual([departments[0], departments[2]])

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), parentFilter: "dept-1" }),
    ).toEqual([departments[1]])

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), glAccountFilter: "without" }),
    ).toEqual([departments[2], departments[1]])

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), searchQuery: "6100" }),
    ).toEqual([departments[0]])
  })

  it("sorts departments by configured sort option", () => {
    const departments = [
      baseDepartment({ id: "a", name: "Zeta", code: "Z", costCentre: "CC-9", status: "archived" }),
      baseDepartment({ id: "b", name: "Alpha", code: "A", costCentre: "CC-1" }),
      baseDepartment({ id: "c", name: "Beta", code: "B", costCentre: "CC-2" }),
    ]

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), sortBy: "name" }).map((d) => d.id),
    ).toEqual(["b", "c", "a"])

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), sortBy: "code" }).map((d) => d.id),
    ).toEqual(["b", "c", "a"])

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), sortBy: "cost_centre" }).map(
        (d) => d.id,
      ),
    ).toEqual(["b", "c", "a"])

    expect(
      filterAndSortDepartments(departments, { ...defaultDepartmentListFilterState(), sortBy: "status" }).map(
        (d) => d.id,
      ),
    ).toEqual(["b", "c", "a"])
  })
})
