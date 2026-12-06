export type DepartmentStatusFilter = "" | "active" | "archived"
export type DepartmentGlAccountFilter = "" | "with" | "without"
export type DepartmentSortFilter = "name" | "code" | "cost_centre" | "status"

export interface DepartmentListFilterState {
  searchQuery: string
  statusFilter: DepartmentStatusFilter
  parentFilter: string
  glAccountFilter: DepartmentGlAccountFilter
  sortBy: DepartmentSortFilter
}

export interface DepartmentListFilterItem {
  id: string
  name: string
  code: string
  costCentre: string
  glAccount?: string | null
  parentDepartmentId?: string | null
  status: string
}

export const defaultDepartmentListFilterState = (): DepartmentListFilterState => ({
  searchQuery: "",
  statusFilter: "",
  parentFilter: "",
  glAccountFilter: "",
  sortBy: "name",
})

export function countActiveDepartmentFilters(state: DepartmentListFilterState): number {
  let count = 0
  if (state.searchQuery.trim()) count += 1
  if (state.statusFilter) count += 1
  if (state.parentFilter) count += 1
  if (state.glAccountFilter) count += 1
  if (state.sortBy !== "name") count += 1
  return count
}

function matchesSearch(department: DepartmentListFilterItem, query: string): boolean {
  const q = query.toLowerCase()
  if (department.name.toLowerCase().includes(q)) return true
  if (department.code.toLowerCase().includes(q)) return true
  if (department.costCentre.toLowerCase().includes(q)) return true
  if (department.glAccount?.toLowerCase().includes(q)) return true
  return false
}

function compareDepartments(
  a: DepartmentListFilterItem,
  b: DepartmentListFilterItem,
  sortBy: DepartmentSortFilter,
): number {
  switch (sortBy) {
    case "code":
      return a.code.localeCompare(b.code, undefined, { sensitivity: "base" })
    case "cost_centre":
      return a.costCentre.localeCompare(b.costCentre, undefined, { sensitivity: "base" })
    case "status":
      if (a.status === b.status) {
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      }
      return a.status === "active" ? -1 : 1
    case "name":
    default:
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  }
}

export function filterAndSortDepartments<T extends DepartmentListFilterItem>(
  departments: T[],
  state: DepartmentListFilterState,
): T[] {
  const search = state.searchQuery.trim()
  const filtered = departments.filter((department) => {
    if (search && !matchesSearch(department, search)) {
      return false
    }
    if (state.statusFilter && department.status !== state.statusFilter) {
      return false
    }
    if (state.parentFilter === "root" && department.parentDepartmentId) {
      return false
    }
    if (state.parentFilter && state.parentFilter !== "root" && department.parentDepartmentId !== state.parentFilter) {
      return false
    }
    const hasGlAccount = Boolean(department.glAccount?.trim())
    if (state.glAccountFilter === "with" && !hasGlAccount) {
      return false
    }
    if (state.glAccountFilter === "without" && hasGlAccount) {
      return false
    }
    return true
  })

  return [...filtered].sort((a, b) => compareDepartments(a, b, state.sortBy))
}
