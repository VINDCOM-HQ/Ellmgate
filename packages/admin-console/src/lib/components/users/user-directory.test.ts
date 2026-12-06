import { describe, expect, it } from "bun:test"
import {
  formatBgExpiry,
  formatDate,
  formatRelative,
  getAssignedKeys,
  isServiceAccount,
  matchedRoles,
  usersPageDescription,
  type Role,
  type User,
} from "./user-directory.ts"

const KEY = { id: "k1", label: "n8n", roleIds: ["r1"], revoked: false }

function user(overrides: Partial<User> = {}): User {
  return {
    id: "u1",
    email: "person@example.com",
    displayName: "Person",
    entraObjectId: "",
    idpUserId: "",
    enabled: true,
    lastLoginAt: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  }
}

describe("user directory helpers", () => {
  it("recognises integration service accounts", () => {
    expect(isServiceAccount(user({ accountKind: "integration" }))).toBe(true)
    expect(isServiceAccount(user({ accountKind: "human" }))).toBe(false)
    expect(isServiceAccount(user())).toBe(false)
  })

  it("lists the assigned integration keys, falling back to the single key", () => {
    expect(getAssignedKeys(user({ integrationKeys: [KEY] }))).toEqual([KEY])
    expect(getAssignedKeys(user({ integrationKeys: [], integrationKey: KEY }))).toEqual([KEY])
    expect(getAssignedKeys(user())).toEqual([])
  })

  it("formats a missing sign-in as never and a missing expiry as empty", () => {
    expect(formatDate(null)).toBe("Never")
    expect(formatRelative(null)).toBe("")
    expect(formatBgExpiry(null)).toBe("")
    expect(formatBgExpiry("2026-11-17T01:30:00.000Z")).toBe(
      new Date("2026-11-17T01:30:00.000Z").toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    )
  })

  it("formats recent activity relative to now", () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    expect(formatRelative(new Date().toISOString())).toBe("just now")
    expect(formatRelative(minutesAgo(5))).toBe("5m ago")
    expect(formatRelative(minutesAgo(180))).toBe("3h ago")
    expect(formatRelative(minutesAgo(60 * 24 * 3))).toBe("3d ago")
    expect(formatRelative(minutesAgo(60 * 24 * 90))).toBe("3mo ago")
  })
})

describe("matchedRoles", () => {
  const role = (id: string, groups: string[] = []): Role => ({
    id,
    name: id,
    entraGroupIds: [],
    idpGroupIds: groups,
    isSystem: false,
  })
  const roles = [role("r-assigned"), role("r-other"), role("r-group", ["grp"])]

  it("returns only the roles the server matched to the user", () => {
    expect(matchedRoles(user({ matchedRoleIds: ["r-assigned", "r-group"] }), roles).map((r) => r.id)).toEqual([
      "r-assigned",
      "r-group",
    ])
  })

  it("returns no roles when the user has no matches, even for roles without groups", () => {
    expect(matchedRoles(user({ matchedRoleIds: [] }), roles)).toEqual([])
    expect(matchedRoles(user(), roles)).toEqual([])
  })

  it("returns a service account's key roles", () => {
    const service = user({ accountKind: "integration", integrationKey: { ...KEY, roleIds: ["r-other"] } })
    expect(matchedRoles(service, roles).map((r) => r.id)).toEqual(["r-other"])
  })
})

describe("usersPageDescription", () => {
  it("describes local accounts that admins add in Community", () => {
    const text = usersPageDescription(true)
    expect(text).toContain("local")
    expect(text).not.toMatch(/SSO|auto-provisioned/i)
  })

  it("describes identity-provider users created on first sign-in with an external IdP", () => {
    expect(usersPageDescription(false)).toMatch(/identity provider/i)
  })
})
