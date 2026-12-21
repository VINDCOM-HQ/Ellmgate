import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const OWNER_ID = "b1000000-0000-4000-8000-0000000000e1"
const MEMBER_ID = "b1000000-0000-4000-8000-0000000000e2"
const ADMIN_ROLE = "c1000000-0000-4000-8000-0000000000e1"
const ENGINEERS = "c1000000-0000-4000-8000-0000000000e2"
const OPERATORS = "c1000000-0000-4000-8000-0000000000e3"
const PICKED = "c1000000-0000-4000-8000-0000000000e4"

type Row = Record<string, unknown>

const tables: Record<string, Row[]> = {}
const fake = createFakeDb(tables)
const resolved: Array<readonly string[]> = []

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/agents-md/resolve.ts", () => ({
  resolveEffectiveAgentsMd: async (input: { matchedRoleIds: readonly string[] }) => {
    resolved.push(input.matchedRoleIds)
    return null
  },
}))

const { resolveAgentsMdEffectiveForUser } = await import("./effective")

function user(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: HOME_TENANT_ID,
    idpUserId: `subject-${id}`,
    displayName: id,
    email: `${id}@corp.example`,
    isOwner: false,
    idpGroupsSnapshot: [],
    ...overrides,
  }
}

function groupRole(id: string, name: string, groups: readonly string[]): Row {
  return {
    id,
    tenantId: HOME_TENANT_ID,
    name,
    applicability: "explicit_groups",
    idpGroupIds: groups,
    entraGroupIds: [],
  }
}

async function matchedRoleIds(userId: string, groups: readonly string[] = []): Promise<string[]> {
  const view = await resolveAgentsMdEffectiveForUser(HOME_TENANT_ID, userId, groups)
  return view.matchedRoles.map((role) => role.id).sort()
}

beforeEach(() => {
  resolved.length = 0
  tables.user = [
    user(OWNER_ID, { isOwner: true }),
    user(MEMBER_ID, { idpGroupsSnapshot: ["grp-eng", ReservedGroups.LOCAL_ADMIN_GROUP] }),
  ]
  tables.role = [
    groupRole(ADMIN_ROLE, "Global Administrator", [ReservedGroups.LOCAL_ADMIN_GROUP]),
    groupRole(ENGINEERS, "Engineers", ["grp-eng"]),
    groupRole(OPERATORS, "Operators", ["grp-ops"]),
    { id: PICKED, tenantId: HOME_TENANT_ID, name: "Picked", applicability: "explicit_subjects", idpGroupIds: [] },
  ]
  tables.role_subject_assignment = [
    { tenantId: HOME_TENANT_ID, roleId: PICKED, subjectId: `subject-${MEMBER_ID}`, status: "active" },
  ]
})

describe("AGENTS.md effective view role matching", () => {
  it("matches the roles from the person's stored groups and assignments without typed-in groups", async () => {
    expect(await matchedRoleIds(MEMBER_ID)).toEqual([ENGINEERS, PICKED].sort())
    expect(resolved).toEqual([expect.arrayContaining([ENGINEERS, PICKED])])
  })

  it("adds typed-in groups to the stored ones", async () => {
    expect(await matchedRoleIds(MEMBER_ID, ["grp-ops"])).toEqual([ENGINEERS, OPERATORS, PICKED].sort())
  })

  it("gives the owner Global Administrator through the owner flag", async () => {
    expect(await matchedRoleIds(OWNER_ID)).toEqual([ADMIN_ROLE])
  })

  it("never matches the owner group from a stored or typed-in group", async () => {
    expect(await matchedRoleIds(MEMBER_ID, [" LOCAL_ADMIN_GROUP "])).not.toContain(ADMIN_ROLE)
    expect(await matchedRoleIds(MEMBER_ID, [ReservedGroups.LOCAL_ADMIN_GROUP])).not.toContain(ADMIN_ROLE)
  })

  it("reports the typed-in groups as the groups tested", async () => {
    const view = await resolveAgentsMdEffectiveForUser(HOME_TENANT_ID, MEMBER_ID, ["grp-ops"])
    expect(view.groupsTested).toEqual(["grp-ops"])
  })
})
