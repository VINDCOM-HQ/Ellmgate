import { describe, expect, test } from "bun:test"
import { roleConfigurationIsComplete, validateRoleApplicability } from "./role-applicability-validation"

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
