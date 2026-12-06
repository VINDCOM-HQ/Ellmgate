import { describe, expect, it } from "bun:test"
import { errorResponse } from "@vindcom/platform-core/http/error-body"
import {
  appliesToSummary,
  applicabilityChoices,
  emptyRoleForm,
  formToPayload,
  friendlyRoleError,
  parseGroupIds,
  roleFormIssue,
  roleRefusalMessage,
  roleToForm,
  roleUsesDepartmentScope,
  withFlag,
  type RoleRecord,
} from "./role-form"

const UUID_A = "a1b2c3d4-e5f6-4789-abcd-ef1234567890"
const UUID_B = "b1b2c3d4-e5f6-4789-abcd-ef1234567890"

function role(overrides: Partial<RoleRecord> = {}): RoleRecord {
  return {
    id: "c1000000-0000-4000-8000-000000000001",
    name: "Developer",
    entraGroupIds: [],
    idpGroupIds: [],
    permissions: {},
    applicability: "tenant_default",
    isSystem: false,
    ...overrides,
  }
}

describe("emptyRoleForm", () => {
  it("starts scoped to specific users with no flags and an unrestricted effort policy", () => {
    expect(emptyRoleForm()).toEqual({
      name: "",
      applicability: "explicit_subjects",
      flags: {},
      groupIds: [],
      assignedUserIds: [],
      effort: { maxEffort: "max", defaultEffort: "auto", allowAuto: true },
      departmentScopeId: "",
    })
  })
})

describe("roleToForm", () => {
  it("keeps every true boolean flag, including ones the checklist does not show", () => {
    const form = roleToForm(role({ permissions: { use_agent: true, view_fleet: true, admin: false } }), [])
    expect(form.flags).toEqual({ use_agent: true, view_fleet: true })
  })

  it("reads a stored effort policy and falls back to defaults when it is malformed", () => {
    const stored = roleToForm(
      role({ permissions: { effortPolicy: { maxEffort: "medium", defaultEffort: "low", allowAuto: false } } }),
      [],
    )
    expect(stored.effort).toEqual({ maxEffort: "medium", defaultEffort: "low", allowAuto: false })
    const broken = roleToForm(role({ permissions: { effortPolicy: { maxEffort: "huge" } } }), [])
    expect(broken.effort).toEqual({ maxEffort: "max", defaultEffort: "auto", allowAuto: true })
  })

  it("reads a stored department scope and ignores anything that is not a string", () => {
    expect(roleToForm(role({ permissions: { department_scope_id: UUID_A } }), []).departmentScopeId).toBe(UUID_A)
    expect(roleToForm(role({ permissions: { department_scope_id: 4 } }), []).departmentScopeId).toBe("")
    expect(roleToForm(role(), []).departmentScopeId).toBe("")
  })

  it("prefers idpGroupIds and falls back to entraGroupIds", () => {
    expect(roleToForm(role({ idpGroupIds: ["g1"], entraGroupIds: [UUID_A] }), []).groupIds).toEqual(["g1"])
    expect(roleToForm(role({ idpGroupIds: [], entraGroupIds: [UUID_A] }), []).groupIds).toEqual([UUID_A])
  })

  it("treats an unknown applicability as group-scoped and carries assigned users", () => {
    const form = roleToForm(role({ applicability: "bogus" }), [UUID_B])
    expect(form.applicability).toBe("explicit_groups")
    expect(form.assignedUserIds).toEqual([UUID_B])
  })
})

describe("withFlag", () => {
  it("returns a new form without mutating the original", () => {
    const original = emptyRoleForm()
    const on = withFlag(original, "view_fleet", true)
    expect(on.flags).toEqual({ view_fleet: true })
    expect(original.flags).toEqual({})
    expect(withFlag(on, "view_fleet", false).flags).toEqual({})
  })
})

describe("formToPayload", () => {
  it("sends only true flags, the effort policy and the selected users for specific users", () => {
    const form = {
      ...emptyRoleForm(),
      name: "  Reviewers ",
      flags: { view_fleet: true },
      assignedUserIds: [UUID_A, UUID_A, UUID_B],
    }
    expect(formToPayload(form)).toEqual({
      name: "Reviewers",
      applicability: "explicit_subjects",
      permissions: { view_fleet: true },
      effortPolicy: { maxEffort: "max", defaultEffort: "auto", allowAuto: true },
      idpGroupIds: [],
      entraGroupIds: [],
      assignedUserIds: [UUID_A, UUID_B],
      departmentScopeId: null,
    })
  })

  it("sends the department scope when one is picked for a role that grants department usage", () => {
    const form = {
      ...emptyRoleForm(),
      name: "Finance",
      flags: { view_department_usage: true },
      assignedUserIds: [UUID_A],
      departmentScopeId: UUID_B,
    }
    expect(formToPayload(form).departmentScopeId).toBe(UUID_B)
  })

  it("clears the scope once the role no longer grants a department-scoped permission", () => {
    const form = { ...emptyRoleForm(), name: "Finance", assignedUserIds: [UUID_A], departmentScopeId: UUID_B }
    expect(formToPayload(form).departmentScopeId).toBeNull()
  })

  it("omits assigned users for everyone and keeps only UUID group IDs in entraGroupIds", () => {
    const form = {
      ...emptyRoleForm(),
      name: "All",
      applicability: "tenant_default" as const,
      assignedUserIds: [UUID_A],
    }
    expect(formToPayload(form).assignedUserIds).toBeUndefined()

    const groups = {
      ...emptyRoleForm(),
      name: "G",
      applicability: "explicit_groups" as const,
      groupIds: [UUID_A, "okta-eng"],
    }
    const payload = formToPayload(groups)
    expect(payload.idpGroupIds).toEqual([UUID_A, "okta-eng"])
    expect(payload.entraGroupIds).toEqual([UUID_A])
    expect(payload.assignedUserIds).toBeUndefined()
  })
})

describe("roleFormIssue", () => {
  it("asks for a name, users or groups before saving", () => {
    expect(roleFormIssue(emptyRoleForm())).toBe("Give the role a name.")
    expect(roleFormIssue({ ...emptyRoleForm(), name: "R" })).toBe("Pick at least one user for this role.")
    expect(roleFormIssue({ ...emptyRoleForm(), name: "R", applicability: "explicit_groups" })).toBe(
      "Add at least one identity provider group, or choose a different option.",
    )
    expect(roleFormIssue({ ...emptyRoleForm(), name: "R", assignedUserIds: [UUID_A] })).toBeNull()
  })

  it("warns before an administrator-level role is applied to everyone", () => {
    const form = {
      ...emptyRoleForm(),
      name: "R",
      applicability: "tenant_default" as const,
      flags: { manage_roles: true },
    }
    expect(roleFormIssue(form)).toBe(friendlyRoleError("privileged_tenant_default_forbidden"))
    const reviewed = { ...form, flags: { view_audit_trail: true } }
    expect(roleFormIssue(reviewed)).toBe(friendlyRoleError("reviewed_access_tenant_default_forbidden"))
  })
})

describe("friendlyRoleError", () => {
  it.each([
    [
      "privileged_tenant_default_forbidden",
      "A role with administrator permissions can't apply to everyone. Pick specific users instead.",
    ],
    ["explicit_subjects_requires_subjects", "Pick at least one user for this role."],
    [
      "seeded_admin_tenant_default_forbidden",
      "The Global Administrator role can't apply to everyone. Pick specific users instead.",
    ],
    [
      "admin_role_requires_assignment",
      "The Global Administrator role must keep at least one user, or nobody could manage the console.",
    ],
    ["assigned_users_invalid", "One or more selected users can't be given this role. Refresh the page and try again."],
    ["role_name_taken", "Another role already uses that name."],
  ])("maps %s", (code, message) => {
    expect(friendlyRoleError(code)).toBe(message)
  })

  it("passes through an unknown server message and falls back when empty", () => {
    expect(friendlyRoleError("Role not found")).toBe("Role not found")
    expect(friendlyRoleError(undefined)).toBe("The role could not be saved. Try again.")
  })
})

describe("roleRefusalMessage", () => {
  function refusal(status: number, code: string, message: string): Response {
    return errorResponse({ status, code, message })
  }

  it("shows the server's admin_role_change_forbidden refusal as a Global Administrator message", async () => {
    const message = await roleRefusalMessage(
      refusal(403, "admin_role_change_forbidden", "Only a Global Administrator can change this role."),
    )
    expect(message).toBe(
      "Only a Global Administrator can create, change, assign or remove roles that carry console permissions.",
    )
  })

  it("shows the server's system_role_read_only refusal as keeping the built-in name and permissions", async () => {
    const message = await roleRefusalMessage(refusal(403, "system_role_read_only", "Read only."))
    expect(message).toBe("Built-in roles keep their name and permissions. You can still change who holds them.")
  })

  it("shows the server's built_in_role_membership_forbidden refusal as needing a Global Administrator", async () => {
    const message = await roleRefusalMessage(refusal(403, "built_in_role_membership_forbidden", "Forbidden."))
    expect(message).toBe("Only a Global Administrator can change who a built-in role applies to.")
  })

  it("shows the console_access_last_holder and global_administrator_last_holder 409 refusals as clear messages", async () => {
    const consoleAccess = await roleRefusalMessage(
      refusal(409, "console_access_last_holder", "Server text for the last console access holder."),
    )
    const globalAdministrator = await roleRefusalMessage(
      refusal(409, "global_administrator_last_holder", "Server text for the last Global Administrator."),
    )
    expect(consoleAccess).toBe(
      "This change would leave nobody able to sign in to the management console. Give another active user a role with console access first.",
    )
    expect(globalAdministrator).toBe(
      "This change would leave nobody able to manage administrator roles. Give another active user the Global Administrator role first.",
    )
    expect(friendlyRoleError("console_access_last_holder")).toBe(consoleAccess)
    expect(friendlyRoleError("global_administrator_last_holder")).toBe(globalAdministrator)
  })

  it("shows the server's message for a refusal code it has no wording for, and the fallback for an unreadable body", async () => {
    expect(await roleRefusalMessage(refusal(404, "not_found", "Role not found"))).toBe("Role not found")
    expect(await roleRefusalMessage(new Response("not json", { status: 500 }))).toBe(
      "The role could not be saved. Try again.",
    )
  })
})

describe("appliesToSummary", () => {
  it("describes everyone, users and groups", () => {
    expect(appliesToSummary(role({ applicability: "tenant_default" }))).toBe("Everyone")
    expect(appliesToSummary(role({ applicability: "explicit_subjects", assignedUserCount: 1 }))).toBe("1 user")
    expect(appliesToSummary(role({ applicability: "explicit_subjects", assignedUserCount: 3 }))).toBe("3 users")
    expect(appliesToSummary(role({ applicability: "explicit_groups", idpGroupIds: ["a", "b"] }))).toBe("2 IdP groups")
    expect(appliesToSummary(role({ applicability: "explicit_groups", idpGroupIds: [] }))).toBe("Nobody yet")
    expect(appliesToSummary(role({ applicability: "explicit_subjects" }))).toBe("Nobody yet")
  })
})

describe("applicabilityChoices", () => {
  it("hides identity provider groups without SSO unless the role already uses them", () => {
    expect(applicabilityChoices(false, "tenant_default").map((choice) => choice.value)).toEqual([
      "tenant_default",
      "explicit_subjects",
    ])
    expect(applicabilityChoices(true, "tenant_default").map((choice) => choice.value)).toEqual([
      "tenant_default",
      "explicit_subjects",
      "explicit_groups",
    ])
    expect(applicabilityChoices(false, "explicit_groups").map((choice) => choice.value)).toContain("explicit_groups")
  })
})

describe("parseGroupIds", () => {
  it("splits on lines and commas, trims and removes duplicates", () => {
    expect(parseGroupIds(` ${UUID_A}\n okta-eng, ${UUID_A}\n\n`)).toEqual([UUID_A, "okta-eng"])
  })
})

describe("roleUsesDepartmentScope", () => {
  it("is true for the usage permissions a department scope narrows", () => {
    expect(roleUsesDepartmentScope({ view_department_usage: true })).toBe(true)
    expect(roleUsesDepartmentScope({ export_chargeback: true })).toBe(true)
    expect(roleUsesDepartmentScope({ use_agent: true })).toBe(false)
  })
})
