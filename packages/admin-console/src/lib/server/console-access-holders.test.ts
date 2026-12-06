import { describe, it, expect } from "bun:test"
import { ConsoleAccessHolders } from "./console-access-holders"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"

const OWNER = { id: "u-owner", subjectId: "local:owner@corp.example", groups: ["local_admin_group"], active: true }
const ALEX = { id: "u-alex", subjectId: "local:alex@corp.example", groups: [], active: true }

const ADMIN_ROLE = {
  id: "r-admin",
  permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
  applicability: "explicit_groups",
  idpGroupIds: ["local_admin_group"],
  entraGroupIds: ["local_admin_group"],
  assignedSubjectIds: [],
}

const HELPDESK = {
  id: "r-helpdesk",
  permissions: { console_access: true, view_fleet: true },
  applicability: "explicit_subjects",
  idpGroupIds: [],
  entraGroupIds: [],
  assignedSubjectIds: [ALEX.subjectId],
}

const state = { users: [OWNER, ALEX], roles: [ADMIN_ROLE, HELPDESK] }

describe("ConsoleAccessHolders", () => {
  it("counts every active user a console_access role applies to", () => {
    expect(ConsoleAccessHolders.holders(state)).toEqual(["u-owner", "u-alex"])
  })

  it("ignores disabled or suspended users and roles without console_access", () => {
    const inactive = {
      users: [{ ...OWNER, active: false }, ALEX],
      roles: [ADMIN_ROLE, { ...HELPDESK, permissions: { view_fleet: true } }],
    }
    expect(ConsoleAccessHolders.holders(inactive)).toEqual([])
  })

  it("allows a change that keeps at least one holder", () => {
    expect(ConsoleAccessHolders.leavesNone(state, ConsoleAccessHolders.withoutUser("u-alex")(state))).toBe(false)
    expect(ConsoleAccessHolders.leavesNone(state, ConsoleAccessHolders.withoutRole("r-helpdesk")(state))).toBe(false)
  })

  it("refuses removing console_access from the last role that carries it", () => {
    const single = { users: [OWNER, ALEX], roles: [ADMIN_ROLE] }
    const stripped = ConsoleAccessHolders.withRole({ id: "r-admin", permissions: { manage_admin_roles: true } })(single)
    expect(ConsoleAccessHolders.leavesNone(single, stripped)).toBe(true)
  })

  it("refuses unassigning the last holder from the role", () => {
    const only = { users: [ALEX], roles: [HELPDESK] }
    const unassigned = ConsoleAccessHolders.withRole({ id: "r-helpdesk", assignedSubjectIds: [] })(only)
    expect(ConsoleAccessHolders.leavesNone(only, unassigned)).toBe(true)
  })

  it("refuses deleting, disabling or suspending the last holder", () => {
    const only = { users: [ALEX, { ...OWNER, groups: [] }], roles: [HELPDESK] }
    expect(ConsoleAccessHolders.leavesNone(only, ConsoleAccessHolders.withoutUser("u-alex")(only))).toBe(true)
  })

  it("refuses deleting the last role that grants console_access", () => {
    const only = { users: [ALEX], roles: [HELPDESK] }
    expect(ConsoleAccessHolders.leavesNone(only, ConsoleAccessHolders.withoutRole("r-helpdesk")(only))).toBe(true)
  })

  it("does not block repairs on a deployment that already has no holder", () => {
    const none = { users: [ALEX], roles: [] }
    expect(ConsoleAccessHolders.leavesNone(none, none)).toBe(false)
  })

  it("counts only active users who hold both console_access and manage_admin_roles as Global Administrators", () => {
    expect(ConsoleAccessHolders.globalAdministrators(state)).toEqual(["u-owner"])
  })

  it("merges permissions across roles when counting Global Administrators", () => {
    const split = {
      users: [ALEX],
      roles: [HELPDESK, { ...HELPDESK, id: "r-roles", permissions: { manage_admin_roles: true } }],
    }
    expect(ConsoleAccessHolders.globalAdministrators(split)).toEqual(["u-alex"])
  })

  it("refuses a change that leaves console holders but no Global Administrator", () => {
    const after = ConsoleAccessHolders.withoutUser("u-owner")(state)
    expect(ConsoleAccessHolders.leavesNone(state, after)).toBe(false)
    expect(ConsoleAccessHolders.leavesNoGlobalAdministrator(state, after)).toBe(true)
  })

  it("refuses unassigning the last Global Administrator's group", () => {
    const after = ConsoleAccessHolders.withRole({ id: "r-admin", idpGroupIds: ["someone-else"], entraGroupIds: [] })(
      state,
    )
    expect(ConsoleAccessHolders.leavesNoGlobalAdministrator(state, after)).toBe(true)
  })

  it("allows removing one Global Administrator while another remains", () => {
    const two = {
      users: [OWNER, ALEX],
      roles: [
        { ...ADMIN_ROLE, assignedSubjectIds: [ALEX.subjectId], applicability: "explicit_groups" },
        {
          ...ADMIN_ROLE,
          id: "r-admin-2",
          applicability: "explicit_subjects",
          idpGroupIds: [],
          entraGroupIds: [],
          assignedSubjectIds: [ALEX.subjectId],
        },
      ],
    }
    expect(
      ConsoleAccessHolders.leavesNoGlobalAdministrator(two, ConsoleAccessHolders.withoutUser("u-owner")(two)),
    ).toBe(false)
  })
})
