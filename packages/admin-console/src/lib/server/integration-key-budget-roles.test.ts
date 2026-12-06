import { describe, expect, it, mock } from "bun:test"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const USER = "d1000000-0000-4000-8000-0000000000c1"
const KEY_ROLE = "r1000000-0000-4000-8000-000000000001"
const USER_ROLE = "r1000000-0000-4000-8000-000000000002"

const userRows: Array<Record<string, unknown>> = []
const resolved: Array<{ tenantId: string; subjectId: string | null | undefined; groups: readonly string[] }> = []

function chain() {
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(userRows).then(resolve),
  }
  node.from = () => node
  node.where = () => node
  node.limit = () => node
  return node
}

mock.module("#db", () => ({ db: () => ({ select: () => chain() }) }))
mock.module("#lib/server/subject-role-resolution.ts", () => ({
  resolveMatchedRoleIdsForSubject: async (input: {
    tenantId: string
    subjectId: string | null | undefined
    groups: readonly string[]
  }) => {
    resolved.push(input)
    return [USER_ROLE, KEY_ROLE]
  },
}))

const { actingPerson, integrationKeyBudgetRoleIds } = await import("./integration-key-budget-roles")

describe("actingPerson", () => {
  it("names the roles of an enabled person", async () => {
    userRows.length = 0
    userRows.push({ id: USER, enabled: true, idpUserId: null, idpGroupsSnapshot: null })
    expect(await actingPerson(TENANT, USER)).toEqual({ kind: "person", roleIds: [USER_ROLE, KEY_ROLE] })
  })

  it("reports a disabled person as unavailable", async () => {
    userRows.length = 0
    userRows.push({ id: USER, enabled: false, idpUserId: null, idpGroupsSnapshot: null })
    expect(await actingPerson(TENANT, USER)).toEqual({ kind: "unavailable" })
  })

  it("reports a deleted person as unavailable", async () => {
    userRows.length = 0
    expect(await actingPerson(TENANT, USER)).toEqual({ kind: "unavailable" })
  })

  it("reports the integration service user as an integration principal that acts for no person", async () => {
    userRows.length = 0
    userRows.push({ id: USER, enabled: true, idpUserId: "integration:key-1", idpGroupsSnapshot: null })
    expect(await actingPerson(TENANT, USER)).toEqual({ kind: "integration" })
  })

  it("reports a disabled integration service user as unavailable", async () => {
    userRows.length = 0
    userRows.push({ id: USER, enabled: false, idpUserId: "integration:key-1", idpGroupsSnapshot: null })
    expect(await actingPerson(TENANT, USER)).toEqual({ kind: "unavailable" })
  })
})

describe("integrationKeyBudgetRoleIds", () => {
  it("uses only the key's own roles for a key that acts for no person", async () => {
    resolved.length = 0
    expect(await integrationKeyBudgetRoleIds(TENANT, { assignedUserId: null, roleIds: [KEY_ROLE] })).toEqual([KEY_ROLE])
    expect(resolved).toEqual([])
  })

  it("adds the roles the assigned user holds, so the key never faces fewer budgets than the user would", async () => {
    resolved.length = 0
    userRows.length = 0
    userRows.push({ id: USER, idpUserId: "idp-subject-1", idpGroupsSnapshot: ["engineering"] })
    expect(await integrationKeyBudgetRoleIds(TENANT, { assignedUserId: USER, roleIds: [KEY_ROLE] })).toEqual([
      KEY_ROLE,
      USER_ROLE,
    ])
    expect(resolved).toEqual([{ tenantId: TENANT, subjectId: "idp-subject-1", groups: ["engineering"] }])
  })

  it("matches a user with no IdP subject by their console id and no groups", async () => {
    resolved.length = 0
    userRows.length = 0
    userRows.push({ id: USER, idpUserId: null, idpGroupsSnapshot: null })
    await integrationKeyBudgetRoleIds(TENANT, { assignedUserId: USER, roleIds: [] })
    expect(resolved).toEqual([{ tenantId: TENANT, subjectId: USER, groups: [] }])
  })

  it("keeps the key's roles when the assigned user is not in this tenant", async () => {
    resolved.length = 0
    userRows.length = 0
    expect(await integrationKeyBudgetRoleIds(TENANT, { assignedUserId: USER, roleIds: [KEY_ROLE] })).toEqual([KEY_ROLE])
    expect(resolved).toEqual([])
  })
})
