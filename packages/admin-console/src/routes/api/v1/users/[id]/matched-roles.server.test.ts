import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  HOME_TENANT_ID,
  FOREIGN_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const OWNER_ID = "b1000000-0000-4000-8000-0000000000b1"
const MEMBER_ID = "b1000000-0000-4000-8000-0000000000b2"
const IMPOSTOR_ID = "b1000000-0000-4000-8000-0000000000b3"
const ADMIN_ROLE = "c1000000-0000-4000-8000-0000000000c1"
const ENGINEERS = "c1000000-0000-4000-8000-0000000000c2"
const EVERYONE = "c1000000-0000-4000-8000-0000000000c3"
const PICKED = "c1000000-0000-4000-8000-0000000000c4"
const NOBODY = "c1000000-0000-4000-8000-0000000000c5"
const LEGACY = "c1000000-0000-4000-8000-0000000000c6"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-0000000000c9"

type Row = Record<string, unknown>

const access = createAccessSimulator()
const tables: Record<string, Row[]> = {}
const fake = createFakeDb(tables)

import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
  getMergedPermissionFlags: access.getMergedPermissionFlags,
}))
import * as actualDirectoryScope from "#lib/server/user-directory-scope.ts"
mock.module("#lib/server/user-directory-scope.ts", () => ({
  ...actualDirectoryScope,
  resolveUserDirectoryUserIds: async () => null,
}))
mock.module("#db", () => ({ db: fake.db }))

const { GET } = await import("./+server")

function user(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: HOME_TENANT_ID,
    idpUserId: `subject-${id}`,
    email: `${id}@corp.example`,
    displayName: id,
    authSource: "oidc",
    isOwner: false,
    idpGroupsSnapshot: [],
    enabled: true,
    ...overrides,
  }
}

function role(id: string, overrides: Row): Row {
  return {
    id,
    tenantId: HOME_TENANT_ID,
    name: id,
    idpGroupIds: [],
    entraGroupIds: [],
    permissions: { use_agent: true },
    isSystem: false,
    ...overrides,
  }
}

async function matchedRoleIds(userId: string): Promise<string[]> {
  const response = await GET(routeEvent(`http://localhost/api/v1/users/${userId}`, {}, { id: userId }) as never)
  expect(response.status).toBe(200)
  const body = (await response.json()) as { data: { matchedRoles: Array<{ id: string }> } }
  return body.data.matchedRoles.map((entry) => entry.id).sort()
}

beforeEach(() => {
  access.signIn(adminPrincipal())
  tables.user = [
    user(OWNER_ID, { authSource: "local", isOwner: true }),
    user(MEMBER_ID, { idpGroupsSnapshot: ["grp-eng", "grp-legacy"] }),
    user(IMPOSTOR_ID, { idpGroupsSnapshot: [ReservedGroups.LOCAL_ADMIN_GROUP, " Local_Admin_Group​ "] }),
  ]
  tables.role = [
    role(ADMIN_ROLE, {
      name: "Global Administrator",
      applicability: "explicit_groups",
      idpGroupIds: [ReservedGroups.LOCAL_ADMIN_GROUP],
      permissions: { console_access: true, manage_admin_roles: true },
      isSystem: true,
    }),
    role(ENGINEERS, { applicability: "explicit_groups", idpGroupIds: ["grp-eng"] }),
    role(EVERYONE, { applicability: "tenant_default" }),
    role(PICKED, { applicability: "explicit_subjects" }),
    role(NOBODY, { applicability: "explicit_groups" }),
    role(LEGACY, { applicability: "explicit_groups", entraGroupIds: ["grp-legacy"] }),
    role(FOREIGN_ROLE, { tenantId: FOREIGN_TENANT_ID, applicability: "tenant_default" }),
  ]
  tables.role_subject_assignment = [
    { tenantId: HOME_TENANT_ID, roleId: PICKED, subjectId: `subject-${MEMBER_ID}`, status: "active" },
    { tenantId: HOME_TENANT_ID, roleId: PICKED, subjectId: `subject-${OWNER_ID}`, status: "revoked" },
  ]
})

describe("GET /api/v1/users/[id] matched roles", () => {
  it("lists the roles the person's groups, assignments and the tenant default give them", async () => {
    expect(await matchedRoleIds(MEMBER_ID)).toEqual([ENGINEERS, EVERYONE, LEGACY, PICKED].sort())
  })

  it("never lists a group role without groups or a role from another tenant", async () => {
    const ids = await matchedRoleIds(MEMBER_ID)
    expect(ids).not.toContain(NOBODY)
    expect(ids).not.toContain(FOREIGN_ROLE)
  })

  it("lists Global Administrator for the owner through the owner flag, ignoring revoked assignments", async () => {
    expect(await matchedRoleIds(OWNER_ID)).toEqual([ADMIN_ROLE, EVERYONE].sort())
  })

  it("does not list Global Administrator for a directory group that copies the owner group name", async () => {
    expect(await matchedRoleIds(IMPOSTOR_ID)).toEqual([EVERYONE])
  })
})
