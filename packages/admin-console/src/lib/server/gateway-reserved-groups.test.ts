import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"

const OWNER_ID = "b1000000-0000-4000-8000-0000000000f1"
const MEMBER_ID = "b1000000-0000-4000-8000-0000000000f2"
const DISABLED_OWNER_ID = "b1000000-0000-4000-8000-0000000000f3"
const ADMIN_ROLE = "c1000000-0000-4000-8000-0000000000f1"
const ENGINEERS = "c1000000-0000-4000-8000-0000000000f2"

const LOOK_ALIKES = [
  ReservedGroups.LOCAL_ADMIN_GROUP,
  "LOCAL_ADMIN_GROUP",
  "Local_Admin_Group",
  "  local_admin_group\t",
  "local_​admin_group",
  "﻿local_admin_group",
  "ｌｏｃａｌ_admin_group",
]

type Row = Record<string, unknown>

const tables: Record<string, Row[]> = {}
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db }))
import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  gatewayDeploymentTenantId: async () => HOME_TENANT_ID,
}))

const { gatewayCallerGroups, resolveEffectiveRoleIds, resolveUserRoleIds } = await import("./gateway-roles")
const { resolvePrincipal } = await import("./session-export/gateway")

function user(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: HOME_TENANT_ID,
    idpUserId: `subject-${id}`,
    email: `${id}@corp.example`,
    enabled: true,
    isOwner: false,
    ...overrides,
  }
}

beforeEach(() => {
  tables.user = [
    user(OWNER_ID, { isOwner: true }),
    user(MEMBER_ID),
    user(DISABLED_OWNER_ID, { isOwner: true, enabled: false }),
  ]
  tables.role = [
    {
      id: ADMIN_ROLE,
      tenantId: HOME_TENANT_ID,
      name: "Global Administrator",
      applicability: "explicit_groups",
      idpGroupIds: [ReservedGroups.LOCAL_ADMIN_GROUP],
      entraGroupIds: [],
      permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
    },
    {
      id: ENGINEERS,
      tenantId: HOME_TENANT_ID,
      name: "Engineers",
      applicability: "explicit_groups",
      idpGroupIds: ["eng"],
      entraGroupIds: [],
      permissions: { use_agent: true },
    },
  ]
  tables.role_subject_assignment = []
  tables.user_department_membership = []
})

describe("groups forwarded by the gateway", () => {
  it("never give a non-owner Global Administrator through any spelling of the owner group", async () => {
    for (const group of LOOK_ALIKES) {
      expect(await resolveUserRoleIds(HOME_TENANT_ID, [group, "eng"], MEMBER_ID)).toEqual([ENGINEERS])
    }
  })

  it("never give Global Administrator when no principal is named", async () => {
    expect(await resolveUserRoleIds(HOME_TENANT_ID, [ReservedGroups.LOCAL_ADMIN_GROUP], null)).toEqual([])
    expect(await resolveEffectiveRoleIds(HOME_TENANT_ID, [ReservedGroups.LOCAL_ADMIN_GROUP], [], null)).toEqual([])
  })

  it("keep Global Administrator for the owner, whose local-issuer token carries the owner group", async () => {
    expect(await resolveUserRoleIds(HOME_TENANT_ID, [ReservedGroups.LOCAL_ADMIN_GROUP], OWNER_ID)).toEqual([ADMIN_ROLE])
    expect(await resolveUserRoleIds(HOME_TENANT_ID, [], OWNER_ID)).toEqual([ADMIN_ROLE])
  })

  it("give a disabled owner nothing from the owner flag", async () => {
    expect(await resolveUserRoleIds(HOME_TENANT_ID, [ReservedGroups.LOCAL_ADMIN_GROUP], DISABLED_OWNER_ID)).toEqual([])
  })

  it("are filtered once into the caller's group set by the shared helper", async () => {
    const header = `${ReservedGroups.LOCAL_ADMIN_GROUP}, LOCAL_ADMIN_GROUP ,eng`
    expect(await gatewayCallerGroups(HOME_TENANT_ID, MEMBER_ID, header)).toEqual(["eng"])
    expect(await gatewayCallerGroups(HOME_TENANT_ID, OWNER_ID, header)).toEqual([
      ReservedGroups.LOCAL_ADMIN_GROUP,
      "eng",
    ])
    expect(await gatewayCallerGroups(HOME_TENANT_ID, null, header)).toEqual(["eng"])
  })
})

describe("session export authority from gateway groups", () => {
  it("does not make a non-owner an export administrator through the owner group", async () => {
    for (const group of LOOK_ALIKES) {
      const principal = await resolvePrincipal(MEMBER_ID, "", [group])
      expect(principal.actor.isAdmin).toBe(false)
      expect(principal.actor.roleIds).toEqual([])
    }
  })

  it("keeps the owner an export administrator", async () => {
    const principal = await resolvePrincipal(OWNER_ID, "", [ReservedGroups.LOCAL_ADMIN_GROUP])
    expect(principal.actor.isAdmin).toBe(true)
    expect(principal.actor.roleIds).toEqual([ADMIN_ROLE])
  })
})
