import { describe, expect, test } from "bun:test"
import { matchRolesForGroups, resolveRoleApplicability, roleAppliesToSubject, roleIsPrivileged } from "./role-matching"

const ADMIN_PERMISSIONS = { manage_admin_roles: true }
const VIEWER_PERMISSIONS = { use_agent: true }

describe("matchRolesForGroups — explicit group applicability", () => {
  const roles = [
    { id: "unscoped", idpGroupIds: [], entraGroupIds: [], permissions: VIEWER_PERMISSIONS },
    { id: "engineering", idpGroupIds: ["eng"], entraGroupIds: [], permissions: VIEWER_PERMISSIONS },
    { id: "legacy-admin", idpGroupIds: [], entraGroupIds: ["admins"], permissions: VIEWER_PERMISSIONS },
  ]

  test("denies an unscoped role when the token carries no group claims", () => {
    expect(matchRolesForGroups(roles, []).map((role) => role.id)).toEqual([])
  })

  test("grants only the group roles the subject actually holds", () => {
    expect(matchRolesForGroups(roles, ["eng"]).map((role) => role.id)).toEqual(["engineering"])
  })

  test("denies every role when the subject groups match nothing", () => {
    expect(matchRolesForGroups(roles, ["finance"]).map((role) => role.id)).toEqual([])
  })

  test("falls back to legacy Entra groups when idpGroupIds are absent", () => {
    expect(matchRolesForGroups(roles, ["admins"]).map((role) => role.id)).toEqual(["legacy-admin"])
  })

  test("prefers idpGroupIds over legacy Entra groups when both are configured", () => {
    const bothConfigured = [{ id: "ops", idpGroupIds: ["ops-idp"], entraGroupIds: ["ops-entra"] }]
    expect(matchRolesForGroups(bothConfigured, ["ops-idp"]).map((role) => role.id)).toEqual(["ops"])
    expect(matchRolesForGroups(bothConfigured, ["ops-entra"]).map((role) => role.id)).toEqual([])
  })

  test("denies roles whose group arrays are null or missing", () => {
    const nullableRoles = [{ id: "null-groups", idpGroupIds: null, entraGroupIds: null }, { id: "missing-groups" }]
    expect(matchRolesForGroups(nullableRoles, []).map((role) => role.id)).toEqual([])
    expect(matchRolesForGroups(nullableRoles, ["anything"]).map((role) => role.id)).toEqual([])
  })

  test("never grants on the basis of an empty group list alone", () => {
    const unscopedAdmin = [{ id: "unscoped-admin", idpGroupIds: [], entraGroupIds: [], permissions: ADMIN_PERMISSIONS }]
    expect(matchRolesForGroups(unscopedAdmin, []).map((role) => role.id)).toEqual([])
    expect(matchRolesForGroups(unscopedAdmin, ["admin"]).map((role) => role.id)).toEqual([])
    expect(matchRolesForGroups(unscopedAdmin, ["any", "groups"]).map((role) => role.id)).toEqual([])
  })

  test("ignores empty-string group identifiers", () => {
    const blankGroups = [{ id: "blank", idpGroupIds: [""], entraGroupIds: [], permissions: VIEWER_PERMISSIONS }]
    expect(matchRolesForGroups(blankGroups, [""]).map((role) => role.id)).toEqual([])
  })
})

describe("tenant_default applicability", () => {
  test("a non-privileged tenant_default role applies to every subject in the tenant", () => {
    const roles = [
      {
        id: "viewer",
        idpGroupIds: [],
        entraGroupIds: [],
        applicability: "tenant_default",
        permissions: VIEWER_PERMISSIONS,
      },
    ]
    expect(matchRolesForGroups(roles, []).map((role) => role.id)).toEqual(["viewer"])
    expect(matchRolesForGroups(roles, ["unrelated"]).map((role) => role.id)).toEqual(["viewer"])
  })

  test("a privileged role can never be tenant_default", () => {
    const privilegedDefault = {
      id: "bad-admin",
      idpGroupIds: [],
      entraGroupIds: [],
      applicability: "tenant_default",
      permissions: ADMIN_PERMISSIONS,
    }
    expect(resolveRoleApplicability(privilegedDefault)).toBe("invalid")
    expect(matchRolesForGroups([privilegedDefault], ["anything"]).map((role) => role.id)).toEqual([])
  })

  test("every privileged permission blocks tenant_default", () => {
    for (const permission of [
      "console_access",
      "manage_admin_roles",
      "manage_role_assignments",
      "manage_users",
      "manage_security",
      "manage_devices",
      "manage_ai",
      "manage_platform",
      "manage_knowledge",
      "manage_usage",
      "manage_roles",
      "manage_policies",
      "manage_models",
      "manage_departments",
      "manage_observability_dashboards",
    ]) {
      const role = { id: permission, applicability: "tenant_default", permissions: { [permission]: true } }
      expect(roleIsPrivileged(role)).toBe(true)
      expect(resolveRoleApplicability(role)).toBe("invalid")
      expect(roleAppliesToSubject(role, new Set(["any"]))).toBe(false)
    }
  })

  test("an unknown or malformed applicability value fails closed", () => {
    for (const applicability of ["everyone", "TENANT_DEFAULT", "", "null", "explicit"]) {
      const role = { id: "bad", idpGroupIds: ["eng"], entraGroupIds: [], applicability }
      expect(resolveRoleApplicability(role)).toBe("invalid")
      expect(roleAppliesToSubject(role, new Set(["eng"]))).toBe(false)
    }
  })

  test("a tenant_default role with groups still applies as a tenant default", () => {
    const role = {
      id: "default-with-groups",
      idpGroupIds: ["eng"],
      entraGroupIds: [],
      applicability: "tenant_default",
      permissions: VIEWER_PERMISSIONS,
    }
    expect(roleAppliesToSubject(role, new Set())).toBe(true)
  })

  test("absent applicability defaults to explicit_groups and therefore fails closed", () => {
    const role = { id: "legacy", idpGroupIds: [], entraGroupIds: [], permissions: VIEWER_PERMISSIONS }
    expect(resolveRoleApplicability(role)).toBe("explicit_groups")
    expect(roleAppliesToSubject(role, new Set(["anything"]))).toBe(false)
  })
})

describe("explicit_subjects applicability", () => {
  const adminRole = {
    id: "admin",
    idpGroupIds: [],
    entraGroupIds: [],
    applicability: "explicit_subjects",
    permissions: ADMIN_PERMISSIONS,
  }

  test("an explicitly assigned subject matches a privileged role", () => {
    const role = { ...adminRole, assignedSubjectIds: ["subject-1"] }
    expect(roleAppliesToSubject(role, { groups: new Set(), subjectId: "subject-1" })).toBe(true)
    expect(matchRolesForGroups([role], [], "subject-1").map((r) => r.id)).toEqual(["admin"])
  })

  test("a different subject does not match", () => {
    const role = { ...adminRole, assignedSubjectIds: ["subject-1"] }
    expect(roleAppliesToSubject(role, { groups: new Set(), subjectId: "subject-2" })).toBe(false)
    expect(matchRolesForGroups([role], ["admin"], "subject-2").map((r) => r.id)).toEqual([])
  })

  test("no assignments means nobody matches", () => {
    const role = { ...adminRole, assignedSubjectIds: [] }
    expect(roleAppliesToSubject(role, { groups: new Set(), subjectId: "subject-1" })).toBe(false)
  })

  test("a missing or blank subject id fails closed", () => {
    const role = { ...adminRole, assignedSubjectIds: ["subject-1"] }
    for (const subjectId of [null, undefined, "", "   "]) {
      expect(roleAppliesToSubject(role, { groups: new Set(), subjectId })).toBe(false)
    }
  })

  test("group membership never substitutes for an explicit subject assignment", () => {
    const role = { ...adminRole, idpGroupIds: ["admins"], assignedSubjectIds: ["subject-1"] }
    expect(roleAppliesToSubject(role, { groups: new Set(["admins"]), subjectId: "subject-2" })).toBe(false)
  })

  test("explicit_subjects is permitted for privileged roles unlike tenant_default", () => {
    expect(resolveRoleApplicability(adminRole)).toBe("explicit_subjects")
    expect(resolveRoleApplicability({ ...adminRole, applicability: "tenant_default" })).toBe("invalid")
  })
})
