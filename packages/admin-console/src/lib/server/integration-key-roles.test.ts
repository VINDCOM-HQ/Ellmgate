import { beforeEach, describe, expect, it, mock } from "bun:test"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"

const state = { rows: [] as Array<{ id: string; permissions: Record<string, unknown> }> }

mock.module("#db", () => ({
  db: () => ({
    select() {
      const builder = { from: () => builder, where: async () => state.rows }
      return builder
    },
  }),
}))

const { IntegrationKeyRoles } = await import("./integration-key-roles")

async function issue(roleIds: readonly string[]): Promise<string | null> {
  try {
    await IntegrationKeyRoles.assertAssignable(TENANT_ID, roleIds)
    return null
  } catch (error) {
    const details = (error as { details?: { issues?: Array<{ message: string }> } }).details
    return details?.issues?.[0]?.message ?? (error as Error).message
  }
}

beforeEach(() => {
  state.rows = []
})

describe("IntegrationKeyRoles", () => {
  it("accepts end-user roles", async () => {
    state.rows = [{ id: "dev", permissions: { use_agent: true, use_tools: true } }]
    expect(await issue(["dev"])).toBeNull()
  })

  it.each([
    ["console access", { console_access: true }],
    ["a manage permission", { manage_ai: true }],
    ["a view permission", { view_audit_trail: true }],
    ["the Global Administrator set", { console_access: true, manage_admin_roles: true }],
  ])("refuses a role carrying %s, whoever is asking", async (_label, permissions) => {
    state.rows = [
      { id: "dev", permissions: { use_agent: true } },
      { id: "admin", permissions },
    ]
    expect(await issue(["dev", "admin"])).toBe(IntegrationKeyRoles.ADMINISTRATOR_ROLE_MESSAGE)
  })

  it("refuses an empty role list and roles outside the organisation", async () => {
    expect(await issue([])).toBe(IntegrationKeyRoles.REQUIRED_MESSAGE)
    state.rows = [{ id: "dev", permissions: {} }]
    expect(await issue(["dev", "foreign"])).toBe(IntegrationKeyRoles.FOREIGN_MESSAGE)
  })
})
