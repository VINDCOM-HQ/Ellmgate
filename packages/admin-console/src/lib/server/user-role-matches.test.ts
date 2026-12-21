import { describe, expect, it } from "bun:test"
import { matchedRoleIdsByUser } from "./user-role-matches"
import { LocalAuth } from "./local-auth"

const groupRole = {
  id: "role-group",
  applicability: "explicit_groups",
  idpGroupIds: ["grp-eng"],
  entraGroupIds: [],
  permissions: { use_agent: true },
}
const subjectRole = {
  id: "role-subject",
  applicability: "explicit_subjects",
  idpGroupIds: [],
  entraGroupIds: [],
  permissions: { console_access: true },
}
const defaultRole = {
  id: "role-default",
  applicability: "tenant_default",
  idpGroupIds: [],
  entraGroupIds: [],
  permissions: { use_agent: true },
}
const unassignedRole = {
  id: "role-unassigned",
  applicability: "explicit_groups",
  idpGroupIds: [],
  entraGroupIds: [],
  permissions: { use_agent: true },
}

const roles = [groupRole, subjectRole, defaultRole, unassignedRole]

describe("matchedRoleIdsByUser", () => {
  it("matches roles only where the user is in a role group, assigned, or covered by the default", () => {
    const matches = matchedRoleIdsByUser(
      [
        { id: "u-eng", idpUserId: "sub-eng", idpGroupsSnapshot: ["grp-eng"] },
        { id: "u-assigned", idpUserId: "sub-assigned", idpGroupsSnapshot: [] },
        { id: "u-plain", idpUserId: "sub-plain", idpGroupsSnapshot: null },
      ],
      roles,
      [{ roleId: "role-subject", subjectId: "sub-assigned" }],
    )

    expect(matches.get("u-eng")).toEqual(["role-group", "role-default"])
    expect(matches.get("u-assigned")).toEqual(["role-subject", "role-default"])
    expect(matches.get("u-plain")).toEqual(["role-default"])
  })

  it("never matches a role with no groups and no assignments", () => {
    const matches = matchedRoleIdsByUser(
      [{ id: "u-1", idpUserId: "sub-1", idpGroupsSnapshot: [] }],
      [unassignedRole],
      [],
    )
    expect(matches.get("u-1")).toEqual([])
  })

  it("does not match a subject assignment to a user with a different subject", () => {
    const matches = matchedRoleIdsByUser(
      [{ id: "u-1", idpUserId: "sub-other", idpGroupsSnapshot: [] }],
      [subjectRole],
      [{ roleId: "role-subject", subjectId: "sub-assigned" }],
    )
    expect(matches.get("u-1")).toEqual([])
  })

  it("refuses a privileged role marked as the tenant default", () => {
    const matches = matchedRoleIdsByUser(
      [{ id: "u-1", idpUserId: "sub-1", idpGroupsSnapshot: [] }],
      [{ ...defaultRole, permissions: { console_access: true } }],
      [],
    )
    expect(matches.get("u-1")).toEqual([])
  })
})

describe("matchedRoleIdsByUser for the owner", () => {
  it("counts the owner in the local admin group even without a group snapshot", () => {
    const adminRole = { ...groupRole, id: "role-admin", idpGroupIds: [LocalAuth.LOCAL_ADMIN_GROUP] }
    const matches = matchedRoleIdsByUser(
      [
        { id: "u-owner", idpUserId: " sub-owner ", idpGroupsSnapshot: null, isOwner: true },
        { id: "u-member", idpUserId: "sub-member", idpGroupsSnapshot: null, isOwner: false },
      ],
      [adminRole, subjectRole],
      [{ roleId: "role-subject", subjectId: "sub-owner" }],
    )
    expect(matches.get("u-owner")).toEqual(["role-admin", "role-subject"])
    expect(matches.get("u-member")).toEqual([])
  })
})

describe("matchedRoleIdsByUser and the reserved owner group", () => {
  const globalAdministrator = {
    id: "role-global-admin",
    applicability: "explicit_groups",
    idpGroupIds: [LocalAuth.LOCAL_ADMIN_GROUP],
    entraGroupIds: [LocalAuth.LOCAL_ADMIN_GROUP],
    permissions: { console_access: true, manage_admin_roles: true },
  }

  it("grants nothing to an identity provider user whose snapshot names the owner group", () => {
    const matches = matchedRoleIdsByUser(
      [
        { id: "u-exact", idpUserId: "sub-exact", idpGroupsSnapshot: ["local_admin_group"], isOwner: false },
        { id: "u-upper", idpUserId: "sub-upper", idpGroupsSnapshot: ["LOCAL_ADMIN_GROUP"] },
        { id: "u-padded", idpUserId: "sub-padded", idpGroupsSnapshot: [" local_admin_group​"] },
      ],
      [globalAdministrator],
      [],
    )
    expect(matches.get("u-exact")).toEqual([])
    expect(matches.get("u-upper")).toEqual([])
    expect(matches.get("u-padded")).toEqual([])
  })

  it("keeps Global Administrator for the real owner, whose group comes from the owner flag", () => {
    const matches = matchedRoleIdsByUser(
      [{ id: "u-owner", idpUserId: "local:owner@corp.example", idpGroupsSnapshot: ["engineering"], isOwner: true }],
      [globalAdministrator],
      [],
    )
    expect(matches.get("u-owner")).toEqual(["role-global-admin"])
  })
})
