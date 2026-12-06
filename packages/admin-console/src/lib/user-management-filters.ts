export type UserStatusFilter = "" | "active" | "disabled"
export type UserKeysFilter = "" | "with" | "without"
export type UserSortFilter = "name" | "last_login" | "created" | "status"

export interface UserListFilterState {
  searchQuery: string
  statusFilter: UserStatusFilter
  departmentFilter: string
  roleFilter: string
  keysFilter: UserKeysFilter
  neverLoggedInOnly: boolean
  sortBy: UserSortFilter
}

export interface UserListFilterItem {
  id: string
  email: string
  displayName: string
  enabled: boolean
  lastLoginAt: string | null
  createdAt: string
  accountKind?: "human" | "integration"
  primaryDepartment?: { id: string; name: string; code: string } | null
  integrationKeys?: Array<{ id: string; label: string; roleIds: string[]; revoked: boolean }>
  integrationKey?: { id: string; label: string; roleIds: string[]; revoked: boolean } | null
}

export interface UserListFilterContext<T extends UserListFilterItem = UserListFilterItem> {
  roleIdsForUser: (user: T) => string[]
  assignedKeyLabels: (user: T) => string[]
}

export const defaultUserListFilterState = (): UserListFilterState => ({
  searchQuery: "",
  statusFilter: "",
  departmentFilter: "",
  roleFilter: "",
  keysFilter: "",
  neverLoggedInOnly: false,
  sortBy: "name",
})

export function countActiveUserFilters(state: UserListFilterState): number {
  let count = 0
  if (state.searchQuery.trim()) count += 1
  if (state.statusFilter) count += 1
  if (state.departmentFilter) count += 1
  if (state.roleFilter) count += 1
  if (state.keysFilter) count += 1
  if (state.neverLoggedInOnly) count += 1
  if (state.sortBy !== "name") count += 1
  return count
}

function matchesSearch<T extends UserListFilterItem>(
  user: T,
  query: string,
  context: UserListFilterContext<T>,
): boolean {
  const q = query.toLowerCase()
  if (user.displayName.toLowerCase().includes(q) || user.email.toLowerCase().includes(q)) {
    return true
  }
  return context.assignedKeyLabels(user).some((label) => label.toLowerCase().includes(q))
}

function compareUsers<T extends UserListFilterItem>(a: T, b: T, sortBy: UserSortFilter): number {
  switch (sortBy) {
    case "last_login": {
      const aTime = a.lastLoginAt ? new Date(a.lastLoginAt).getTime() : 0
      const bTime = b.lastLoginAt ? new Date(b.lastLoginAt).getTime() : 0
      return bTime - aTime
    }
    case "created":
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    case "status":
      if (a.enabled === b.enabled) {
        return a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" })
      }
      return a.enabled ? -1 : 1
    case "name":
    default:
      return a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" })
  }
}

export function filterAndSortUsers<T extends UserListFilterItem>(
  users: T[],
  state: UserListFilterState,
  context: UserListFilterContext<T>,
): T[] {
  const search = state.searchQuery.trim()
  const filtered = users.filter((user) => {
    if (search && !matchesSearch(user, search, context)) {
      return false
    }
    if (state.statusFilter === "active" && !user.enabled) {
      return false
    }
    if (state.statusFilter === "disabled" && user.enabled) {
      return false
    }
    if (state.departmentFilter === "unassigned") {
      if (user.primaryDepartment) {
        return false
      }
    } else if (state.departmentFilter && user.primaryDepartment?.id !== state.departmentFilter) {
      return false
    }
    if (state.roleFilter && !context.roleIdsForUser(user).includes(state.roleFilter)) {
      return false
    }
    const keyCount = context.assignedKeyLabels(user).length
    if (state.keysFilter === "with" && keyCount === 0) {
      return false
    }
    if (state.keysFilter === "without" && keyCount > 0) {
      return false
    }
    if (state.neverLoggedInOnly && user.lastLoginAt) {
      return false
    }
    return true
  })

  return [...filtered].sort((a, b) => compareUsers(a, b, state.sortBy))
}
