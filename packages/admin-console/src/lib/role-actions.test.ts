import { describe, expect, it } from "bun:test"
import { RoleActions } from "./role-actions"
import type { RoleRecord } from "./role-form"

const globalAdministrator = { console_access: true, manage_admin_roles: true, manage_role_assignments: true }
const roleAssigner = { console_access: true, manage_role_assignments: true }
const configurationReader = { console_access: true, view_configuration: true }

const builtInAdministrator: RoleRecord = {
  id: "r-ga",
  name: "Global Administrator",
  permissions: { console_access: true, manage_admin_roles: true },
  applicability: "explicit_groups",
  isSystem: true,
}

const builtInEndUser: RoleRecord = {
  id: "r-dev",
  name: "Developer",
  permissions: { use_agent: true, use_tools: true },
  applicability: "tenant_default",
  isSystem: true,
}

const customAdministrator: RoleRecord = {
  id: "r-ops",
  name: "Operations readers",
  permissions: { console_access: true, view_configuration: true },
  applicability: "explicit_subjects",
  isSystem: false,
}

const customScoped: RoleRecord = {
  id: "r-scope",
  name: "Finance scope",
  permissions: { department_scope_id: "d1000000-0000-4000-8000-000000000001" },
  applicability: "explicit_subjects",
  isSystem: false,
}

const customAdvisor: RoleRecord = {
  id: "r-advisor",
  name: "Advisor reviewers",
  permissions: { advisorPolicy: { mode: "review" } },
  applicability: "explicit_subjects",
  isSystem: false,
}

const customEndUser: RoleRecord = {
  id: "r-fin",
  name: "Finance analysts",
  permissions: { use_agent: true },
  applicability: "explicit_subjects",
  isSystem: false,
}

describe("RoleActions.canCreate", () => {
  it("offers Create Role only to manage_admin_roles or manage_role_assignments", () => {
    expect(RoleActions.canCreate(globalAdministrator)).toBe(true)
    expect(RoleActions.canCreate(roleAssigner)).toBe(true)
    expect(RoleActions.canCreate(configurationReader)).toBe(false)
    expect(RoleActions.canCreate({ manage_role_assignments: true })).toBe(false)
  })
})

describe("RoleActions.sheetAccess", () => {
  it("shows every role read only, with no save, to a viewer who cannot write roles", () => {
    for (const role of [builtInAdministrator, customEndUser, null]) {
      expect(RoleActions.sheetAccess(configurationReader, role)).toEqual({
        canSave: false,
        membership: false,
        permissions: false,
        notice: "Read only. Changing roles needs the Manage administrator roles or Assign end-user roles permission.",
      })
    }
  })

  it("locks a role that carries console permissions, a department scope or an Advisor policy for a viewer without manage_admin_roles", () => {
    for (const role of [builtInAdministrator, customAdministrator, customScoped, customAdvisor]) {
      expect(RoleActions.sheetAccess(roleAssigner, role)).toEqual({
        canSave: false,
        membership: false,
        permissions: false,
        notice:
          "Only a Global Administrator can create, change, assign or remove roles that carry console permissions.",
      })
    }
  })

  it("lets a role assigner change a built-in end-user role's effort but not who it applies to", () => {
    expect(RoleActions.sheetAccess(roleAssigner, builtInEndUser)).toEqual({
      canSave: true,
      membership: false,
      permissions: false,
      notice: "Only a Global Administrator can change who a built-in role applies to.",
    })
  })

  it("lets a role assigner create and change end-user roles without granting console permissions", () => {
    const expected = {
      canSave: true,
      membership: true,
      permissions: false,
      notice: "Only a Global Administrator can grant console permissions.",
    }
    expect(RoleActions.sheetAccess(roleAssigner, customEndUser)).toEqual(expected)
    expect(RoleActions.sheetAccess(roleAssigner, null)).toEqual(expected)
  })

  it("lets a Global Administrator change everything except a built-in role's permissions", () => {
    const open = { canSave: true, membership: true, permissions: true, notice: null }
    expect(RoleActions.sheetAccess(globalAdministrator, customAdministrator)).toEqual(open)
    expect(RoleActions.sheetAccess(globalAdministrator, null)).toEqual(open)
    expect(RoleActions.sheetAccess(globalAdministrator, builtInAdministrator)).toEqual({ ...open, permissions: false })
  })
})

describe("RoleActions.canDelete", () => {
  it("offers delete only on custom roles the viewer may change", () => {
    expect(RoleActions.canDelete(globalAdministrator, customAdministrator)).toBe(true)
    expect(RoleActions.canDelete(globalAdministrator, builtInAdministrator)).toBe(false)
    expect(RoleActions.canDelete(roleAssigner, customEndUser)).toBe(true)
    expect(RoleActions.canDelete(roleAssigner, customAdministrator)).toBe(false)
    expect(RoleActions.canDelete(roleAssigner, builtInEndUser)).toBe(false)
    expect(RoleActions.canDelete(configurationReader, customEndUser)).toBe(false)
  })
})
