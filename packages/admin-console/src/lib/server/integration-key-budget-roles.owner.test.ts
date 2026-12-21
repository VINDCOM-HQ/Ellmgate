import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"

const OWNER_ID = "b1000000-0000-4000-8000-0000000000e7"
const MEMBER_ID = "b1000000-0000-4000-8000-0000000000e8"
const ADMIN_ROLE = "c1000000-0000-4000-8000-0000000000e7"
const KEY_ROLE = "c1000000-0000-4000-8000-0000000000e8"

type Row = Record<string, unknown>

const tables: Record<string, Row[]> = {}
const fake = createFakeDb(tables)
mock.module("#db", () => ({ db: fake.db }))

const { actingPerson, integrationKeyBudgetRoleIds } = await import("./integration-key-budget-roles")

function user(id: string, overrides: Row): Row {
  return {
    id,
    tenantId: HOME_TENANT_ID,
    idpUserId: `subject-${id}`,
    enabled: true,
    isOwner: false,
    idpGroupsSnapshot: [],
    ...overrides,
  }
}

beforeEach(() => {
  tables.user = [
    user(OWNER_ID, { isOwner: true }),
    user(MEMBER_ID, { idpGroupsSnapshot: [ReservedGroups.LOCAL_ADMIN_GROUP, " LOCAL_ADMIN_GROUP "] }),
  ]
  tables.role = [
    {
      id: ADMIN_ROLE,
      tenantId: HOME_TENANT_ID,
      applicability: "explicit_groups",
      idpGroupIds: [ReservedGroups.LOCAL_ADMIN_GROUP],
      entraGroupIds: [],
      permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
    },
  ]
  tables.role_subject_assignment = []
})

describe("integration keys acting for the owner", () => {
  it("keep Global Administrator for the person the key acts for", async () => {
    expect(await actingPerson(HOME_TENANT_ID, OWNER_ID)).toEqual({ kind: "person", roleIds: [ADMIN_ROLE] })
  })

  it("face the Global Administrator budgets of the person the key is assigned to", async () => {
    expect(
      await integrationKeyBudgetRoleIds(HOME_TENANT_ID, { assignedUserId: OWNER_ID, roleIds: [KEY_ROLE] }),
    ).toEqual([KEY_ROLE, ADMIN_ROLE])
  })

  it("never give Global Administrator through a stored group named like the owner group", async () => {
    expect(await actingPerson(HOME_TENANT_ID, MEMBER_ID)).toEqual({ kind: "person", roleIds: [] })
    expect(
      await integrationKeyBudgetRoleIds(HOME_TENANT_ID, { assignedUserId: MEMBER_ID, roleIds: [KEY_ROLE] }),
    ).toEqual([KEY_ROLE])
  })
})
