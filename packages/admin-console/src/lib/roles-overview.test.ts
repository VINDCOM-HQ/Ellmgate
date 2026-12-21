import { describe, expect, it } from "bun:test"
import type { RoleRecord } from "#lib/role-form.ts"
import {
  DEFAULT_ROLE_FILTERS,
  countActiveRoleFilters,
  filterRoleOverviews,
  roleAccess,
  roleAreas,
  roleHolders,
  roleOverview,
  roleWho,
  type RoleHolderSource,
} from "./roles-overview"

function role(overrides: Partial<RoleRecord> = {}): RoleRecord {
  return {
    id: "role-1",
    name: "Custom",
    entraGroupIds: [],
    idpGroupIds: [],
    permissions: {},
    applicability: "explicit_subjects",
    isSystem: false,
    assignedUserCount: 0,
    ...overrides,
  }
}

function user(overrides: Partial<RoleHolderSource> = {}): RoleHolderSource {
  return {
    id: "user-1",
    email: "ada@example.com",
    displayName: "Ada",
    enabled: true,
    accountKind: "human",
    matchedRoleIds: ["role-1"],
    ...overrides,
  }
}

describe("roles overview", () => {
  it("treats a role with console sign-in as console access and anything else as apps only", () => {
    expect(roleAccess(role({ permissions: { console_access: true } }))).toBe("admin")
    expect(roleAccess(role({ permissions: { use_agent: true } }))).toBe("apps")
  })

  it("groups granted console permissions by area and leaves sign-in out", () => {
    const areas = roleAreas(role({ permissions: { console_access: true, manage_ai: true, manage_users: true } }))
    expect(areas.map((area) => area.id)).toEqual(["identity", "configuration"])
    expect(areas.every((area) => area.granted.length > 0)).toBe(true)
  })

  it("lists only enabled people, never integration accounts, sorted by name", () => {
    const holders = roleHolders("role-1", [
      user({ id: "b", displayName: "Zed" }),
      user({ id: "a", displayName: "Amy" }),
      user({ id: "c", enabled: false }),
      user({ id: "d", accountKind: "integration" }),
      user({ id: "e", matchedRoleIds: ["other"] }),
    ])
    expect(holders.map((holder) => holder.id)).toEqual(["a", "b"])
  })

  it("describes who holds the role for each applicability", () => {
    expect(roleWho(role({ applicability: "tenant_default" }), null, "unavailable").kind).toBe("everyone")
    expect(roleWho(role(), [user()], "unavailable")).toMatchObject({ kind: "people", label: "1 person" })
    expect(roleWho(role(), [], "unavailable")).toMatchObject({ kind: "nobody", label: "Nobody yet" })
  })

  it("shows the built-in owner mapping as the console owner in Community and never as a group", () => {
    const owner = role({ applicability: "explicit_groups", idpGroupIds: ["local_admin_group"], isSystem: true })
    expect(roleWho(owner, null, "unavailable")).toMatchObject({ kind: "owner", label: "Console owner" })
    expect(roleWho(role({ applicability: "explicit_groups", idpGroupIds: ["g1"] }), null, "unavailable").kind).toBe("nobody")
  })

  it("counts identity provider groups only where the licence allows them", () => {
    const grouped = role({ applicability: "explicit_groups", idpGroupIds: ["g1", "g2"] })
    expect(roleWho(grouped, null, "available")).toMatchObject({ kind: "groups", label: "2 identity provider groups" })
  })

  it("filters by type, assignment, access and text across names, holders and permissions", () => {
    const admin = roleOverview(role({ id: "admin", name: "Admin", isSystem: true, permissions: { console_access: true, manage_ai: true } }), [user({ matchedRoleIds: ["admin"] })], "unavailable")
    const unused = roleOverview(role({ id: "unused", name: "Unused" }), [], "unavailable")
    const all = [admin, unused]
    expect(filterRoleOverviews(all, { ...DEFAULT_ROLE_FILTERS, type: "custom" })).toEqual([unused])
    expect(filterRoleOverviews(all, { ...DEFAULT_ROLE_FILTERS, assignment: "unassigned" })).toEqual([unused])
    expect(filterRoleOverviews(all, { ...DEFAULT_ROLE_FILTERS, access: "admin" })).toEqual([admin])
    expect(filterRoleOverviews(all, { ...DEFAULT_ROLE_FILTERS, query: "ada" })).toEqual([admin])
    expect(countActiveRoleFilters({ ...DEFAULT_ROLE_FILTERS, query: "  ", type: "system" })).toBe(1)
  })
})
