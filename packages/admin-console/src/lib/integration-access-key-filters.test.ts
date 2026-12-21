import { describe, expect, it } from "bun:test"
import {
  countActiveIntegrationKeyFilters,
  defaultIntegrationKeyFilterState,
  filterAndSortIntegrationKeys,
  resolveIntegrationKeyStatus,
  type IntegrationKeyFilterItem,
} from "./integration-access-key-filters"

const nowMs = Date.parse("2026-06-18T12:00:00.000Z")

const baseKey = (overrides: Partial<IntegrationKeyFilterItem> = {}): IntegrationKeyFilterItem => ({
  id: "key-1",
  label: "n8n prod",
  assignedUserId: "user-1",
  assignedUser: { id: "user-1", email: "alice@example.com", displayName: "Alice Example" },
  roleIds: ["role-admin"],
  allowedModelIds: ["azure:gpt-4o"],
  ipAllowlist: ["10.0.0.0/8"],
  expiresAt: "2026-12-31T00:00:00.000Z",
  revoked: false,
  createdByEmail: "admin@example.com",
  createdAt: "2026-01-01T10:00:00.000Z",
  ...overrides,
})

const context = {
  roleNameById: {
    "role-admin": "Admin",
    "role-user": "User",
  },
}

describe("integration-access-key-filters", () => {
  it("resolves lifecycle status", () => {
    expect(resolveIntegrationKeyStatus(baseKey(), nowMs)).toBe("active")
    expect(resolveIntegrationKeyStatus(baseKey({ expiresAt: "2026-01-01T00:00:00.000Z" }), nowMs)).toBe("expired")
    expect(resolveIntegrationKeyStatus(baseKey({ revoked: true }), nowMs)).toBe("revoked")
  })

  it("counts active filters excluding defaults", () => {
    expect(countActiveIntegrationKeyFilters(defaultIntegrationKeyFilterState())).toBe(0)
    expect(
      countActiveIntegrationKeyFilters({
        ...defaultIntegrationKeyFilterState(),
        searchQuery: "n8n",
        statusFilter: "active",
        sortBy: "user",
      }),
    ).toBe(3)
  })

  it("filters by search, status, role, user, models, and IP allowlist", () => {
    const keys = [
      baseKey(),
      baseKey({
        id: "key-2",
        label: "LangChain",
        assignedUserId: null,
        assignedUser: null,
        roleIds: ["role-user"],
        allowedModelIds: [],
        ipAllowlist: [],
        expiresAt: null,
      }),
      baseKey({
        id: "key-3",
        label: "Legacy",
        revoked: true,
        ipAllowlist: [],
      }),
    ]

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), statusFilter: "revoked" },
        context,
        nowMs,
      ),
    ).toEqual([keys[2]])

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), roleFilter: "role-user" },
        context,
        nowMs,
      ),
    ).toEqual([keys[1]])

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), assignedUserFilter: "unassigned" },
        context,
        nowMs,
      ),
    ).toEqual([keys[1]])

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), modelsFilter: "all" },
        context,
        nowMs,
      ),
    ).toEqual([keys[1]])

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), ipAllowlistFilter: "with" },
        context,
        nowMs,
      ),
    ).toEqual([keys[0]])

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), searchQuery: "LangChain" },
        context,
        nowMs,
      ),
    ).toEqual([keys[1]])
  })

  it("sorts keys by configured sort option", () => {
    const keys = [
      baseKey({ id: "a", label: "Zeta", createdAt: "2026-01-01T10:00:00.000Z" }),
      baseKey({
        id: "b",
        label: "Alpha",
        assignedUser: { id: "user-2", email: "zara@example.com", displayName: "Zara" },
        createdAt: "2026-06-01T10:00:00.000Z",
        expiresAt: "2026-03-01T00:00:00.000Z",
      }),
      baseKey({
        id: "c",
        label: "Beta",
        createdAt: "2026-03-01T10:00:00.000Z",
        expiresAt: null,
        revoked: true,
      }),
    ]

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), sortBy: "platform" },
        context,
        nowMs,
      ).map((key) => key.id),
    ).toEqual(["b", "c", "a"])

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), sortBy: "created" },
        context,
        nowMs,
      ).map((key) => key.id),
    ).toEqual(["b", "c", "a"])

    expect(
      filterAndSortIntegrationKeys(
        keys,
        { ...defaultIntegrationKeyFilterState(), sortBy: "status" },
        context,
        nowMs,
      ).map((key) => key.id),
    ).toEqual(["a", "b", "c"])
  })
})

describe("integration key toolbar filters", () => {
  it("combines all filters and counts every active one", () => {
    const filters = { ...defaultIntegrationKeyFilterState(), searchQuery: "n8n", statusFilter: "active" as const, roleFilter: "role-admin", assignedUserFilter: "user-1", modelsFilter: "restricted" as const, ipAllowlistFilter: "with" as const, sortBy: "created" as const }
    const keys = [baseKey(), baseKey({ id: "excluded", ipAllowlist: [] })]
    expect(filterAndSortIntegrationKeys(keys, filters, context, nowMs)).toEqual([keys[0]])
    expect(countActiveIntegrationKeyFilters(filters)).toBe(7)
    const withoutIpFilter = { ...filters, ipAllowlistFilter: defaultIntegrationKeyFilterState().ipAllowlistFilter }
    expect(filterAndSortIntegrationKeys(keys, withoutIpFilter, context, nowMs)).toHaveLength(2)
  })
  it("counts nothing for the default state or a blank search", () => {
    const remaining = defaultIntegrationKeyFilterState()
    expect(countActiveIntegrationKeyFilters(remaining)).toBe(0)
    expect(countActiveIntegrationKeyFilters({ ...remaining, searchQuery: "  " })).toBe(0)
  })
})
