import { describe, expect, it } from "bun:test"
import {
  countActiveUserFilters,
  defaultUserListFilterState,
  filterAndSortUsers,
  type UserListFilterContext,
  type UserListFilterItem,
} from "./user-management-filters"

const baseUser = (overrides: Partial<UserListFilterItem> = {}): UserListFilterItem => ({
  id: "user-1",
  email: "alice@example.com",
  displayName: "Alice Example",
  enabled: true,
  lastLoginAt: "2026-06-01T10:00:00.000Z",
  createdAt: "2026-01-01T10:00:00.000Z",
  primaryDepartment: { id: "dept-a", name: "Engineering", code: "ENG" },
  ...overrides,
})

const context: UserListFilterContext = {
  roleIdsForUser: (user) => {
    if (user.accountKind === "integration") {
      return user.integrationKeys?.[0]?.roleIds ?? user.integrationKey?.roleIds ?? []
    }
    return ["role-default"]
  },
  assignedKeyLabels: (user) => {
    if (user.integrationKeys && user.integrationKeys.length > 0) {
      return user.integrationKeys.map((key) => key.label)
    }
    return user.integrationKey ? [user.integrationKey.label] : []
  },
}

describe("user-management-filters", () => {
  it("counts active filters excluding defaults", () => {
    expect(countActiveUserFilters(defaultUserListFilterState())).toBe(0)
    expect(
      countActiveUserFilters({
        ...defaultUserListFilterState(),
        searchQuery: "alice",
        statusFilter: "active",
        sortBy: "last_login",
      }),
    ).toBe(3)
  })

  it("filters by search, status, department, role, keys, and never logged in", () => {
    const users = [
      baseUser(),
      baseUser({
        id: "user-2",
        email: "bob@example.com",
        displayName: "Bob Example",
        enabled: false,
        lastLoginAt: null,
        primaryDepartment: null,
      }),
      baseUser({
        id: "user-3",
        email: "svc@integration.internal",
        displayName: "Integration: n8n",
        accountKind: "integration",
        integrationKeys: [{ id: "key-1", label: "n8n prod", roleIds: ["role-admin"], revoked: false }],
      }),
    ]

    expect(filterAndSortUsers(users, { ...defaultUserListFilterState(), statusFilter: "disabled" }, context)).toEqual([
      users[1],
    ])

    expect(
      filterAndSortUsers(users, { ...defaultUserListFilterState(), departmentFilter: "unassigned" }, context),
    ).toEqual([users[1]])

    expect(filterAndSortUsers(users, { ...defaultUserListFilterState(), roleFilter: "role-admin" }, context)).toEqual([
      users[2],
    ])

    expect(filterAndSortUsers(users, { ...defaultUserListFilterState(), keysFilter: "with" }, context)).toEqual([
      users[2],
    ])

    expect(filterAndSortUsers(users, { ...defaultUserListFilterState(), neverLoggedInOnly: true }, context)).toEqual([
      users[1],
    ])

    expect(filterAndSortUsers(users, { ...defaultUserListFilterState(), searchQuery: "n8n" }, context)).toEqual([
      users[2],
    ])
  })

  it("sorts users by configured sort option", () => {
    const users = [
      baseUser({ id: "a", displayName: "Zara", lastLoginAt: "2026-06-01T10:00:00.000Z" }),
      baseUser({ id: "b", displayName: "Aaron", lastLoginAt: "2026-06-10T10:00:00.000Z", enabled: false }),
      baseUser({ id: "c", displayName: "Mia", lastLoginAt: null, createdAt: "2026-05-01T10:00:00.000Z" }),
    ]

    expect(
      filterAndSortUsers(users, { ...defaultUserListFilterState(), sortBy: "name" }, context).map((u) => u.id),
    ).toEqual(["b", "c", "a"])

    expect(
      filterAndSortUsers(users, { ...defaultUserListFilterState(), sortBy: "last_login" }, context).map((u) => u.id),
    ).toEqual(["b", "a", "c"])

    expect(
      filterAndSortUsers(users, { ...defaultUserListFilterState(), sortBy: "status" }, context).map((u) => u.id),
    ).toEqual(["c", "a", "b"])
  })
})
