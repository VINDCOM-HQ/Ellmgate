import { describe, expect, it } from "bun:test"
import { UserActions } from "./user-actions.ts"
import type { Role, User } from "./user-directory.ts"

const CONSOLE_ROLE: Role = {
  id: "r-console",
  name: "Console reader",
  entraGroupIds: [],
  idpGroupIds: [],
  isSystem: false,
  permissions: { console_access: true, view_configuration: true },
}

const END_USER_ROLE: Role = {
  id: "r-member",
  name: "Finance analysts",
  entraGroupIds: [],
  idpGroupIds: [],
  isSystem: false,
  permissions: { use_agent: true },
}

const ROLES = [CONSOLE_ROLE, END_USER_ROLE]

function user(overrides: Partial<User> & Pick<User, "id" | "email">): User {
  return {
    displayName: overrides.email,
    entraObjectId: "",
    idpUserId: overrides.id,
    enabled: true,
    authSource: "local",
    isOwner: false,
    lastLoginAt: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    accountKind: "human",
    matchedRoleIds: [],
    ...overrides,
  }
}

function viewer(flags: Record<string, boolean>, isOwner = false): UserActions.Viewer {
  return { flags: { console_access: true, ...flags }, isOwner, email: "viewer@example.com", isCommunityMode: true }
}

const member = user({ id: "u-member", email: "member@example.com", matchedRoleIds: ["r-member"] })
const administrator = user({ id: "u-admin", email: "admin@example.com", matchedRoleIds: ["r-console"] })
const disabledMember = user({ id: "u-off", email: "off@example.com", enabled: false, matchedRoleIds: ["r-member"] })

const userAdministrator = viewer({ manage_users: true })
const globalAdministrator = viewer({ manage_users: true, manage_admin_roles: true }, true)
const configurationReader = viewer({ view_configuration: true })

describe("UserActions.lock", () => {
  it("locks every account action for a viewer without manage_users", () => {
    expect(UserActions.lock(configurationReader, member, ROLES)).toBe("manage_users_required")
    expect(UserActions.lock(configurationReader, administrator, ROLES)).toBe("manage_users_required")
  })

  it("locks actions on someone who can sign in to the console for a user administrator without manage_admin_roles", () => {
    expect(UserActions.holdsConsoleAccess(administrator, ROLES)).toBe(true)
    expect(UserActions.holdsConsoleAccess(member, ROLES)).toBe(false)
    expect(UserActions.lock(userAdministrator, administrator, ROLES)).toBe("global_administrator_required")
    expect(UserActions.lock(userAdministrator, member, ROLES)).toBeNull()
    expect(UserActions.lock(globalAdministrator, administrator, ROLES)).toBeNull()
  })

  it("explains each lock in fixed text", () => {
    expect(UserActions.lockMessage("manage_users_required")).toBe(
      "Read only. Changing users needs the Manage users permission.",
    )
    expect(UserActions.lockMessage("global_administrator_required")).toBe(
      "Only a Global Administrator can change someone who can sign in to the management console.",
    )
  })
})

describe("UserActions.canAddUsers", () => {
  it("offers Add user only to manage_users while the console signs people in itself", () => {
    expect(UserActions.canAddUsers(userAdministrator)).toBe(true)
    expect(UserActions.canAddUsers(configurationReader)).toBe(false)
    expect(UserActions.canAddUsers({ ...userAdministrator, isCommunityMode: false })).toBe(false)
  })
})

describe("UserActions.canResetPassword", () => {
  it("offers reset password on an enabled local member to a user administrator", () => {
    expect(UserActions.canResetPassword(userAdministrator, member, ROLES)).toBe(true)
  })

  it("offers no reset password for a disabled user", () => {
    expect(UserActions.canResetPassword(userAdministrator, disabledMember, ROLES)).toBe(false)
    expect(UserActions.canResetPassword(globalAdministrator, disabledMember, ROLES)).toBe(false)
  })

  it("offers no reset password without manage_users", () => {
    expect(UserActions.canResetPassword(configurationReader, member, ROLES)).toBe(false)
  })

  it("offers reset password on an administrator to the owner only", () => {
    expect(UserActions.canResetPassword(userAdministrator, administrator, ROLES)).toBe(false)
    expect(UserActions.canResetPassword(viewer({ manage_users: true, manage_admin_roles: true }), administrator, ROLES)).toBe(
      false,
    )
    expect(UserActions.canResetPassword(globalAdministrator, administrator, ROLES)).toBe(true)
  })

  it("offers no reset password on the owner, a service account, an identity provider account or the viewer", () => {
    const owner = user({ id: "u-owner", email: "owner@example.com", isOwner: true })
    const service = user({ id: "u-svc", email: "svc@integrations.local", accountKind: "integration" })
    const federated = user({ id: "u-sso", email: "sso@example.com", authSource: "oidc" })
    const self = user({ id: "u-self", email: "Viewer@Example.com" })
    for (const target of [owner, service, federated, self]) {
      expect(UserActions.canResetPassword(globalAdministrator, target, ROLES)).toBe(false)
    }
    expect(UserActions.canResetPassword({ ...globalAdministrator, isCommunityMode: false }, member, ROLES)).toBe(false)
  })
})
