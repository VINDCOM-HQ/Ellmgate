import { describe, expect, test } from "bun:test"
import { matchRolesForGroups, roleAppliesToSubject } from "./role-matching"

const ADMIN_PERMISSIONS = { manage_admin_roles: true }

describe("tenant admin bootstrap outcomes", () => {
  test("a group-bootstrapped Admin role matches only that group", () => {
    const admin = {
      id: "admin",
      idpGroupIds: ["tenant-admins"],
      entraGroupIds: [],
      applicability: "explicit_groups",
      permissions: ADMIN_PERMISSIONS,
    }
    expect(matchRolesForGroups([admin], ["tenant-admins"], "anyone").map((r) => r.id)).toEqual(["admin"])
    expect(matchRolesForGroups([admin], ["other"], "anyone").map((r) => r.id)).toEqual([])
    expect(matchRolesForGroups([admin], [], "anyone").map((r) => r.id)).toEqual([])
  })

  test("a subject-bootstrapped Admin role matches only the assigned subject", () => {
    const admin = {
      id: "admin",
      idpGroupIds: [],
      entraGroupIds: [],
      applicability: "explicit_subjects",
      assignedSubjectIds: ["founder-subject"],
      permissions: ADMIN_PERMISSIONS,
    }
    expect(roleAppliesToSubject(admin, { groups: new Set(), subjectId: "founder-subject" })).toBe(true)
    expect(roleAppliesToSubject(admin, { groups: new Set(["tenant-admins"]), subjectId: "someone-else" })).toBe(false)
  })

  test("a bootstrapped tenant never yields a tenant-wide Admin", () => {
    for (const applicability of ["explicit_groups", "explicit_subjects"]) {
      const admin = { id: "admin", applicability, permissions: ADMIN_PERMISSIONS, idpGroupIds: [], entraGroupIds: [] }
      expect(roleAppliesToSubject(admin, { groups: new Set(["anything"]), subjectId: "anyone" })).toBe(false)
    }
    const tenantWideAdmin = { id: "admin", applicability: "tenant_default", permissions: ADMIN_PERMISSIONS }
    expect(roleAppliesToSubject(tenantWideAdmin, { groups: new Set(), subjectId: "anyone" })).toBe(false)
  })

  test("seeded non-privileged tenant defaults still reach every subject", () => {
    const viewer = { id: "viewer", applicability: "tenant_default", permissions: { use_agent: true } }
    const developer = { id: "developer", applicability: "tenant_default", permissions: { use_tools: true } }
    expect(matchRolesForGroups([viewer, developer], [], "anyone").map((r) => r.id)).toEqual(["viewer", "developer"])
  })

  test("Ops Viewer no longer reaches every subject by default", () => {
    const opsViewer = {
      id: "ops-viewer",
      applicability: "explicit_groups",
      idpGroupIds: [],
      entraGroupIds: [],
      permissions: { view_operational_logs: true, view_observability_dashboards: true },
    }
    expect(matchRolesForGroups([opsViewer], [], "anyone").map((r) => r.id)).toEqual([])
    expect(matchRolesForGroups([opsViewer], ["ops"], "anyone").map((r) => r.id)).toEqual([])

    const migrated = { ...opsViewer, idpGroupIds: ["ops"] }
    expect(matchRolesForGroups([migrated], ["ops"], "anyone").map((r) => r.id)).toEqual(["ops-viewer"])
  })
})
