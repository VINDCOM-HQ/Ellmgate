import { describe, expect, it } from "bun:test"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { securityRecipientsOf, type RecipientUser } from "./security-recipients"

const SECURITY_ROLE = {
  id: "r-security",
  applicability: "explicit_groups",
  idpGroupIds: ["sec-team"],
  entraGroupIds: [],
  permissions: { console_access: true, manage_security: true },
}
const NO_CONSOLE_ROLE = {
  id: "r-app-only",
  applicability: "explicit_groups",
  idpGroupIds: ["app-only"],
  entraGroupIds: [],
  permissions: { manage_security: true },
}
const VIEWER_ROLE = {
  id: "r-viewer",
  applicability: "explicit_groups",
  idpGroupIds: ["viewers"],
  entraGroupIds: [],
  permissions: { console_access: true, view_configuration: true },
}
const OWNER_ROLE = {
  id: "r-owner",
  applicability: "explicit_groups",
  idpGroupIds: [LocalAuth.LOCAL_ADMIN_GROUP],
  entraGroupIds: [],
  permissions: { console_access: true, manage_platform: true, manage_security: true },
}

function user(id: string, groups: string[], overrides: Partial<RecipientUser> = {}): RecipientUser {
  return {
    id,
    idpUserId: `sub-${id}`,
    idpGroupsSnapshot: groups,
    isOwner: false,
    email: `${id}@corp.example`,
    displayName: `User ${id}`,
    enabled: true,
    suspendedAt: null,
    isGuest: false,
    ...overrides,
  }
}

describe("securityRecipientsOf", () => {
  const roles = [SECURITY_ROLE, NO_CONSOLE_ROLE, VIEWER_ROLE, OWNER_ROLE]

  it("lists only enabled, unsuspended members who hold manage_security with console access", () => {
    const users = [
      user("alice", ["sec-team"]),
      user("owner", [], { isOwner: true }),
      user("bob", ["viewers"]),
      user("carol", ["app-only"]),
      user("dave", ["sec-team"], { enabled: false }),
      user("erin", ["sec-team"], { suspendedAt: new Date("2026-11-01T00:00:00Z") }),
      user("frank", ["sec-team"], { isGuest: true }),
      user("gina", ["sec-team"], { email: "not-an-address" }),
    ]
    expect(securityRecipientsOf(users, roles, []).map((recipient) => recipient.id)).toEqual(["alice", "owner"])
  })

  it("counts a direct role assignment as well as a group", () => {
    const users = [user("henry", [])]
    const direct = [{ roleId: "r-security", subjectId: "sub-henry" }]
    const assignedRoles = [{ ...SECURITY_ROLE, applicability: "explicit_subjects", idpGroupIds: [] }]
    expect(securityRecipientsOf(users, assignedRoles, direct)).toEqual([
      { id: "henry", displayName: "User henry", email: "henry@corp.example" },
    ])
  })
})
