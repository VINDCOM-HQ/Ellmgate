import { describe, expect, it, test } from "bun:test"
import {
  roleChangeNeedsIdentityProviderGroups,
  roleConfigurationIsComplete,
  validateRoleApplicability,
} from "./role-applicability-validation"
import { roleAppliesToSubject } from "./role-matching"

const ADMIN = { manage_admin_roles: true }
const VIEWER = { use_agent: true }
const OPS_VIEWER = { view_operational_logs: true, view_observability_dashboards: true }

describe("role applicability validation", () => {
  test("explicit_groups with zero groups is rejected", () => {
    const result = validateRoleApplicability({
      applicability: "explicit_groups",
      idpGroupIds: [],
      entraGroupIds: [],
      permissions: VIEWER,
    })
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reasonCode).toBe("explicit_groups_requires_groups")
  })

  test("a zero-mapping Ops Viewer role is incomplete configuration, not a functioning role", () => {
    const opsViewer = {
      applicability: "explicit_groups",
      idpGroupIds: [],
      entraGroupIds: [],
      permissions: OPS_VIEWER,
      name: "Ops Viewer",
      isSystem: true,
    }
    expect(roleConfigurationIsComplete(opsViewer)).toBe(false)
    expect(roleConfigurationIsComplete({ ...opsViewer, idpGroupIds: ["ops"] })).toBe(true)
  })

  test("checks the same group list the role matcher uses", () => {
    const legacyOnly = {
      applicability: "explicit_groups",
      idpGroupIds: [],
      entraGroupIds: ["legacy"],
      permissions: VIEWER,
    }
    expect(validateRoleApplicability(legacyOnly).ok).toBe(true)
    expect(roleAppliesToSubject(legacyOnly, new Set(["legacy"]))).toBe(true)

    const blankIdpOverLegacy = { ...legacyOnly, idpGroupIds: [" "] }
    expect(validateRoleApplicability(blankIdpOverLegacy)).toMatchObject({
      ok: false,
      reasonCode: "explicit_groups_requires_groups",
    })
    expect(roleAppliesToSubject(blankIdpOverLegacy, new Set(["legacy"]))).toBe(false)
  })

  test("explicit_subjects with zero subjects is rejected", () => {
    const result = validateRoleApplicability({
      applicability: "explicit_subjects",
      assignedSubjectIds: [],
      permissions: ADMIN,
    })
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reasonCode).toBe("explicit_subjects_requires_subjects")
  })

  test("a privileged role cannot be tenant_default", () => {
    const result = validateRoleApplicability({ applicability: "tenant_default", permissions: ADMIN })
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reasonCode).toBe("privileged_tenant_default_forbidden")
  })

  test("the seeded Admin role cannot become tenant_default even without privileged permissions", () => {
    const result = validateRoleApplicability({
      applicability: "tenant_default",
      permissions: {},
      isSystem: true,
      name: "Global Administrator",
    })
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reasonCode).toBe("seeded_admin_tenant_default_forbidden")
  })

  test("a non-privileged role may be tenant_default", () => {
    const result = validateRoleApplicability({ applicability: "tenant_default", permissions: VIEWER })
    expect(result.ok).toBe(true)
    expect(result.ok === true && result.applicability).toBe("tenant_default")
  })

  test("unknown applicability is rejected", () => {
    for (const applicability of ["everyone", "TENANT_DEFAULT", "", "explicit"]) {
      const result = validateRoleApplicability({ applicability, permissions: VIEWER })
      expect(result.ok).toBe(false)
      expect(result.ok === false && result.reasonCode).toBe("unknown_applicability")
    }
  })

  test("cross-tenant group and subject references are rejected", () => {
    const groupResult = validateRoleApplicability(
      { applicability: "explicit_groups", idpGroupIds: ["foreign"], permissions: VIEWER },
      { tenantGroupIds: new Set(["local"]) },
    )
    expect(groupResult.ok === false && groupResult.reasonCode).toBe("cross_tenant_group_reference")

    const subjectResult = validateRoleApplicability(
      { applicability: "explicit_subjects", assignedSubjectIds: ["foreign"], permissions: ADMIN },
      { tenantSubjectIds: new Set(["local"]) },
    )
    expect(subjectResult.ok === false && subjectResult.reasonCode).toBe("cross_tenant_subject_reference")
  })

  test("blank and whitespace group or subject identifiers do not satisfy applicability", () => {
    expect(
      validateRoleApplicability({ applicability: "explicit_groups", idpGroupIds: ["", "   "], permissions: VIEWER }).ok,
    ).toBe(false)
    expect(
      validateRoleApplicability({ applicability: "explicit_subjects", assignedSubjectIds: ["  "], permissions: ADMIN })
        .ok,
    ).toBe(false)
  })

  test("an update cannot leave a privileged role without valid applicability", () => {
    const strippedGroups = validateRoleApplicability({
      applicability: "explicit_groups",
      idpGroupIds: [],
      entraGroupIds: [],
      permissions: ADMIN,
    })
    expect(strippedGroups.ok).toBe(false)

    const strippedSubjects = validateRoleApplicability({
      applicability: "explicit_subjects",
      assignedSubjectIds: [],
      permissions: ADMIN,
    })
    expect(strippedSubjects.ok).toBe(false)
  })
})

describe("roleChangeNeedsIdentityProviderGroups", () => {
  const groupRole = { applicability: "explicit_groups", groupIds: ["eng"] }
  const subjectRole = { applicability: "explicit_subjects", groupIds: [] }
  const ownerAdmin = { applicability: "explicit_groups", groupIds: ["local_admin_group", "local_admin_group"] }

  it("needs the licence to create a group-scoped role or a role carrying group IDs", () => {
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: null,
        applicability: "explicit_groups",
        groupIds: ["eng"],
        reservedBindingAllowed: false,
      }),
    ).toBe(true)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: null,
        applicability: "explicit_groups",
        groupIds: [],
        reservedBindingAllowed: false,
      }),
    ).toBe(true)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: null,
        applicability: "explicit_subjects",
        groupIds: ["local_admin_group"],
        reservedBindingAllowed: false,
      }),
    ).toBe(true)
  })

  it("does not need the licence for roles without groups", () => {
    for (const applicability of ["explicit_subjects", "tenant_default"]) {
      expect(
        roleChangeNeedsIdentityProviderGroups({
          stored: null,
          applicability,
          groupIds: [],
          reservedBindingAllowed: false,
        }),
      ).toBe(false)
    }
  })

  it("needs the licence to switch a role to groups or add a group to it", () => {
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: subjectRole,
        applicability: "explicit_groups",
        groupIds: ["eng"],
        reservedBindingAllowed: false,
      }),
    ).toBe(true)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: { applicability: "explicit_subjects", groupIds: ["eng"] },
        applicability: "explicit_groups",
        groupIds: ["eng"],
        reservedBindingAllowed: false,
      }),
    ).toBe(true)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: groupRole,
        applicability: "explicit_groups",
        groupIds: ["eng", "ops"],
        reservedBindingAllowed: false,
      }),
    ).toBe(true)
  })

  it("lets a group role keep or shrink its groups and lets any role leave groups", () => {
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: groupRole,
        applicability: "explicit_groups",
        groupIds: ["eng", "eng"],
        reservedBindingAllowed: false,
      }),
    ).toBe(false)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: { applicability: "explicit_groups", groupIds: ["eng", "ops"] },
        applicability: "explicit_groups",
        groupIds: ["eng"],
        reservedBindingAllowed: false,
      }),
    ).toBe(false)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: groupRole,
        applicability: "explicit_subjects",
        groupIds: [],
        reservedBindingAllowed: false,
      }),
    ).toBe(false)
  })

  it("allows only the owner group binding on the built-in Global Administrator", () => {
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: { applicability: "explicit_subjects", groupIds: [] },
        applicability: "explicit_groups",
        groupIds: ["local_admin_group"],
        reservedBindingAllowed: true,
      }),
    ).toBe(false)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: ownerAdmin,
        applicability: "explicit_groups",
        groupIds: ["local_admin_group", "eng"],
        reservedBindingAllowed: true,
      }),
    ).toBe(true)
    expect(
      roleChangeNeedsIdentityProviderGroups({
        stored: { applicability: "explicit_subjects", groupIds: [] },
        applicability: "explicit_groups",
        groupIds: ["local_admin_group"],
        reservedBindingAllowed: false,
      }),
    ).toBe(true)
  })
})
