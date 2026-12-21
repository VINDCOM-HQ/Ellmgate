import { describe, expect, it } from "bun:test"
import { errorResponse } from "@vindcom/platform-core/http/error-body"
import {
  appliesToSummary,
  applicabilityChoices,
  CONSOLE_OWNER_GROUP_ID,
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
    const form = roleToForm(role({ permissions: { use_agent: true, view_fleet: true, admin: false } }), [], "available")
    expect(form.flags).toEqual({ use_agent: true, view_fleet: true })
  })

  it("reads a stored effort policy and falls back to defaults when it is malformed", () => {
    const stored = roleToForm(
      role({ permissions: { effortPolicy: { maxEffort: "medium", defaultEffort: "low", allowAuto: false } } }),
      [],
      "available",
    )
    expect(stored.effort).toEqual({ maxEffort: "medium", defaultEffort: "low", allowAuto: false })
    const broken = roleToForm(role({ permissions: { effortPolicy: { maxEffort: "huge" } } }), [], "available")
    expect(broken.effort).toEqual({ maxEffort: "max", defaultEffort: "auto", allowAuto: true })
  })

  it("reads a stored department scope and ignores anything that is not a string", () => {
    expect(roleToForm(role({ permissions: { department_scope_id: UUID_A } }), [], "available").departmentScopeId).toBe(
      UUID_A,
    )
    expect(roleToForm(role({ permissions: { department_scope_id: 4 } }), [], "available").departmentScopeId).toBe("")
    expect(roleToForm(role(), [], "available").departmentScopeId).toBe("")
  })

  it("prefers idpGroupIds and falls back to entraGroupIds", () => {
    expect(roleToForm(role({ idpGroupIds: ["g1"], entraGroupIds: [UUID_A] }), [], "available").groupIds).toEqual(["g1"])
    expect(roleToForm(role({ idpGroupIds: [], entraGroupIds: [UUID_A] }), [], "available").groupIds).toEqual([UUID_A])
  })

  it("treats an unknown applicability as group-scoped and carries assigned users", () => {
    const form = roleToForm(role({ applicability: "bogus" }), [UUID_B], "available")
    expect(form.applicability).toBe("explicit_groups")
    expect(form.assignedUserIds).toEqual([UUID_B])
  })

  it("keeps a group-scoped role on groups while the identity provider licence is active", () => {
    for (const groups of ["available", "unconfigured"] as const) {
      const form = roleToForm(role({ applicability: "explicit_groups", idpGroupIds: ["okta-eng"] }), [], groups)
      expect(form.applicability).toBe("explicit_groups")
      expect(form.groupIds).toEqual(["okta-eng"])
    }
  })

  it("keeps the console owner mapping without the licence so saving preserves it", () => {
    const owner = role({ applicability: "explicit_groups", idpGroupIds: [CONSOLE_OWNER_GROUP_ID] })
    const form = roleToForm(owner, [], "unavailable")
    expect(form.applicability).toBe("explicit_groups")
    expect(formToPayload({ ...form, name: "Global Administrator" })).toMatchObject({
      applicability: "explicit_groups",
      idpGroupIds: [CONSOLE_OWNER_GROUP_ID],
    })
  })

  it("opens any other group-scoped role on specific users without the licence and keeps its stored groups", () => {
    const form = roleToForm(
      role({ applicability: "explicit_groups", idpGroupIds: ["okta-eng"] }),
      [UUID_B],
      "unavailable",
    )
    expect(form.applicability).toBe("explicit_subjects")
    expect(form.groupIds).toEqual(["okta-eng"])
    const payload = formToPayload({ ...form, name: "Engineers" })
    expect(payload.applicability).toBe("explicit_subjects")
    expect(payload.idpGroupIds).toEqual(["okta-eng"])
    expect(payload.assignedUserIds).toEqual([UUID_B])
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

  it("omits assigned users for everyone and sends every group ID in idpGroupIds only", () => {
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
    expect(payload).not.toHaveProperty("entraGroupIds")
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
  it("describes everyone, users and groups with the identity provider licence", () => {
    expect(appliesToSummary(role({ applicability: "tenant_default" }), "available")).toBe("Everyone")
    expect(appliesToSummary(role({ applicability: "explicit_subjects", assignedUserCount: 1 }), "available")).toBe(
      "1 user",
    )
    expect(appliesToSummary(role({ applicability: "explicit_subjects", assignedUserCount: 3 }), "available")).toBe(
      "3 users",
    )
    expect(appliesToSummary(role({ applicability: "explicit_groups", idpGroupIds: ["a", "b"] }), "available")).toBe(
      "2 IdP groups",
    )
    expect(appliesToSummary(role({ applicability: "explicit_groups", idpGroupIds: [] }), "available")).toBe(
      "Nobody yet",
    )
    expect(appliesToSummary(role({ applicability: "explicit_subjects" }), "available")).toBe("Nobody yet")
    expect(
      appliesToSummary(
        role({ applicability: "explicit_groups", idpGroupIds: [CONSOLE_OWNER_GROUP_ID] }),
        "unconfigured",
      ),
    ).toBe("1 IdP group")
  })

  it("never mentions groups without the licence", () => {
    expect(
      appliesToSummary(
        role({ applicability: "explicit_groups", idpGroupIds: [CONSOLE_OWNER_GROUP_ID] }),
        "unavailable",
      ),
    ).toBe("Console owner")
    expect(
      appliesToSummary(
        role({ applicability: "explicit_groups", idpGroupIds: [], entraGroupIds: [CONSOLE_OWNER_GROUP_ID] }),
        "unavailable",
      ),
    ).toBe("Console owner")
    expect(appliesToSummary(role({ applicability: "explicit_groups", idpGroupIds: ["a", "b"] }), "unavailable")).toBe(
      "Nobody yet",
    )
    expect(appliesToSummary(role({ applicability: "explicit_subjects", assignedUserCount: 2 }), "unavailable")).toBe(
      "2 users",
    )
    expect(appliesToSummary(role({ applicability: "tenant_default" }), "unavailable")).toBe("Everyone")
  })
})

describe("applicabilityChoices", () => {
  const values = (choices: ReturnType<typeof applicabilityChoices>) => choices.map((choice) => choice.value)
  const owner = role({ applicability: "explicit_groups", idpGroupIds: [CONSOLE_OWNER_GROUP_ID] })
  const grouped = role({ applicability: "explicit_groups", idpGroupIds: ["okta-eng"] })

  it("offers identity provider groups when licensed and configured", () => {
    const choices = applicabilityChoices("available", null)
    expect(values(choices)).toEqual(["tenant_default", "explicit_subjects", "explicit_groups"])
    expect(choices[2]).toMatchObject({ label: "Identity provider groups" })
    expect(choices[2].disabled).toBeUndefined()
  })

  it("shows groups disabled with a note when licensed before an identity provider is configured", () => {
    const choices = applicabilityChoices("unconfigured", null)
    expect(values(choices)).toEqual(["tenant_default", "explicit_subjects", "explicit_groups"])
    expect(choices[2]).toMatchObject({ disabled: true, note: "Configure an identity provider first." })
    expect(applicabilityChoices("unconfigured", owner)[2].disabled).toBeUndefined()
  })

  it("never offers groups without the licence", () => {
    expect(values(applicabilityChoices("unavailable", null))).toEqual(["tenant_default", "explicit_subjects"])
    expect(values(applicabilityChoices("unavailable", grouped))).toEqual(["tenant_default", "explicit_subjects"])
    expect(
      applicabilityChoices("unavailable", grouped).some((choice) => /group|identity provider/i.test(choice.label)),
    ).toBe(false)
  })

  it("keeps the built-in console owner mapping as a read-only choice without the licence", () => {
    const choices = applicabilityChoices("unavailable", owner)
    expect(values(choices)).toEqual(["tenant_default", "explicit_subjects", "explicit_groups"])
    expect(choices[2].label).toBe("Console owner account (built in)")
    expect(`${choices[2].label} ${choices[2].description}`).not.toMatch(/group|identity provider/i)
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
