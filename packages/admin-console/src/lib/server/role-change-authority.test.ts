import { describe, expect, it } from "bun:test"
import { friendlyRoleError } from "#lib/role-form.ts"
import { RoleChangeAuthority } from "./role-change-authority"

const USER_ADMIN = { console_access: true, manage_role_assignments: true, manage_users: true }
const GLOBAL_ADMIN = { ...USER_ADMIN, manage_admin_roles: true }

const change = (overrides: Partial<RoleChangeAuthority.Change>): RoleChangeAuthority.Change => ({
  before: { use_agent: true },
  after: { use_agent: true },
  system: false,
  renamed: false,
  permissionsChanged: false,
  membershipChanged: false,
  ...overrides,
})

describe("RoleChangeAuthority.refusal", () => {
  it("lets a user administrator assign a custom end-user role", () => {
    expect(RoleChangeAuthority.refusal(USER_ADMIN, change({ membershipChanged: true }))).toBeNull()
  })

  it("refuses a user administrator changing who a built-in end-user role applies to", () => {
    expect(RoleChangeAuthority.refusal(USER_ADMIN, change({ system: true, membershipChanged: true }))).toEqual({
      code: RoleChangeAuthority.BUILT_IN_MEMBERSHIP_CODE,
      message: RoleChangeAuthority.BUILT_IN_MEMBERSHIP_MESSAGE,
    })
  })

  it("lets a user administrator change only the effort policy of a built-in end-user role", () => {
    expect(RoleChangeAuthority.refusal(USER_ADMIN, change({ system: true }))).toBeNull()
  })

  it("lets a Global Administrator change who a built-in role applies to", () => {
    expect(RoleChangeAuthority.refusal(GLOBAL_ADMIN, change({ system: true, membershipChanged: true }))).toBeNull()
  })

  it("still keeps built-in names and permissions read-only for everyone", () => {
    expect(RoleChangeAuthority.refusal(GLOBAL_ADMIN, change({ system: true, renamed: true }))?.code).toBe(
      RoleChangeAuthority.READ_ONLY_CODE,
    )
  })

  it("still refuses administrator roles to anyone without manage_admin_roles", () => {
    expect(RoleChangeAuthority.refusal(USER_ADMIN, change({ after: { console_access: true } }))?.code).toBe(
      RoleChangeAuthority.ADMIN_ROLE_CODE,
    )
  })

  it("has a friendly message for the new refusal", () => {
    expect(friendlyRoleError(RoleChangeAuthority.BUILT_IN_MEMBERSHIP_CODE)).toBe(
      RoleChangeAuthority.BUILT_IN_MEMBERSHIP_MESSAGE,
    )
  })
})

describe("RoleChangeAuthority.refusal for department usage scopes", () => {
  const SCOPED = { view_department_usage: true, department_scope_id: "22222222-0000-4000-8000-000000000002" }

  it("refuses a user administrator creating, changing, clearing or assigning a scoped role", () => {
    for (const scoped of [
      change({ before: null, after: SCOPED }),
      change({ before: { view_department_usage: true }, after: SCOPED, permissionsChanged: true }),
      change({ before: SCOPED, after: { view_department_usage: true }, permissionsChanged: true }),
      change({ before: SCOPED, after: SCOPED, membershipChanged: true }),
      change({ before: SCOPED, after: null }),
    ]) {
      expect(RoleChangeAuthority.refusal(USER_ADMIN, scoped)?.code).toBe(RoleChangeAuthority.ADMIN_ROLE_CODE)
    }
  })

  it("treats a bare stored scope as administrative too", () => {
    const bare = { department_scope_id: "22222222-0000-4000-8000-000000000002" }
    expect(RoleChangeAuthority.refusal(USER_ADMIN, change({ before: {}, after: bare }))?.code).toBe(
      RoleChangeAuthority.ADMIN_ROLE_CODE,
    )
  })

  it("lets a Global Administrator manage scoped custom roles", () => {
    expect(RoleChangeAuthority.refusal(GLOBAL_ADMIN, change({ before: null, after: SCOPED }))).toBeNull()
  })
})

describe("RoleChangeAuthority.refusal for Advisor overrides", () => {
  it("refuses a user administrator adding or removing an Advisor override, which relaxes security review", () => {
    const relaxed = { use_agent: true, advisorPolicy: { sensitivity: "permissive" } }
    for (const relaxing of [
      change({ before: { use_agent: true }, after: relaxed, permissionsChanged: true }),
      change({ before: relaxed, after: { use_agent: true }, permissionsChanged: true }),
    ]) {
      expect(RoleChangeAuthority.refusal(USER_ADMIN, relaxing)?.code).toBe(RoleChangeAuthority.ADMIN_ROLE_CODE)
    }
    expect(RoleChangeAuthority.refusal(GLOBAL_ADMIN, change({ before: null, after: relaxed }))).toBeNull()
  })
})
