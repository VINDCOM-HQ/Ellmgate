import { beforeEach, describe, expect, it, mock } from "bun:test"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { ApiError } from "#lib/server/api-utils.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const ROLE = "c1000000-0000-4000-8000-000000000001"
const OTHER_ROLE = "c2000000-0000-4000-8000-000000000002"
const CALLER_USER = "d1000000-0000-4000-8000-000000000001"

let serviceAuthorised = true
let matchedRoles: string[] = [ROLE]
let callerUser: string | null = CALLER_USER
let blockSettings: PolicyBlock.Settings = PolicyBlock.DEFAULTS

const tables = {
  policy: [
    {
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 1,
      roleIds: [],
      userIds: [],
      type: "tool",
      controls: [{ id: "read_only", version: 2, params: { readOnlyTools: ["github_get_issue"] } }],
      onBlock: "end_turn",
      rules: [{ ruleId: "r-fetch", permission: "webfetch", pattern: "https://docs/*", action: "allow" }],
    },
    {
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 2,
      roleIds: [ROLE],
      userIds: [],
      type: "tool",
      controls: [{ id: "block_network", version: 1, params: {} }, { id: "no_shell", version: 1, params: {} }],
      onBlock: "inherit",
      rules: [{ ruleId: "r-bash", permission: "bash", pattern: "rm *", action: "deny" }],
    },
    {
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 3,
      roleIds: [OTHER_ROLE],
      userIds: [],
      type: "tool",
      controls: [],
      onBlock: "inherit",
      rules: [{ ruleId: "r-other", permission: "websearch", pattern: "*", action: "deny" }],
    },
    {
      tenantId: FOREIGN_TENANT_ID,
      enabled: true,
      priority: 1,
      roleIds: [],
      userIds: [],
      type: "tool",
      controls: [{ id: "maximum_restriction", version: 1, params: {} }],
      onBlock: "inherit",
      rules: [{ ruleId: "r-foreign", permission: "*", pattern: "*", action: "deny" }],
    },
  ],
  tool_permission: [] as Record<string, unknown>[],
}
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!serviceAuthorised) throw new ApiError(401, "unauthorized")
  },
}))
import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  gatewayDeploymentTenantId: async () => HOME_TENANT_ID,
}))
mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async () => ({ id: CALLER_USER }),
  resolveDbUserIdForTenant: async () => callerUser,
}))
const actualRoles = await import("#lib/server/gateway-roles.ts")
mock.module("#lib/server/gateway-roles.ts", () => ({
  ...actualRoles,
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: () => null,
  resolveEffectiveRoleIds: async () => matchedRoles,
}))
const actualBlock = await import("#lib/server/policy-block-settings.ts")
mock.module("#lib/server/policy-block-settings.ts", () => ({
  ...actualBlock,
  loadManagedPolicyBlock: async () => blockSettings,
}))

const route = await import("./+server")

function fetchPolicy(query = "") {
  const url = `http://localhost/internal/v1/gateway/users/u/tool-policy${query}`
  return route.GET({ request: new Request(url), url: new URL(url), params: { userId: "u" } } as never)
}

async function policyOf(response: Response): Promise<GatewayCatalogueApi.ToolPolicy> {
  return GatewayCatalogueApi.ToolPolicyResponse.parse(await response.json()).data
}

describe("GET /internal/v1/gateway/users/{userId}/tool-policy", () => {
  beforeEach(() => {
    serviceAuthorised = true
    matchedRoles = [ROLE]
    callerUser = CALLER_USER
    blockSettings = PolicyBlock.DEFAULTS
  })

  it("answers 401 without the gateway service token", async () => {
    serviceAuthorised = false
    expect((await fetchPolicy()).status).toBe(401)
  })

  it("refuses a query string with 400", async () => {
    expect((await fetchPolicy("?surface=webui")).status).toBe(400)
  })

  it("returns the caller's controls that apply in every app, the gateway rules with positions and the block settings", async () => {
    const response = await fetchPolicy()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const policy = await policyOf(response)
    expect(policy.controls.map((control) => control.id).sort()).toEqual(["block_network", "read_only"])
    expect(policy.rules.map((rule) => rule.ruleId)).toContain("r-fetch")
    expect(policy.rules.map((rule) => rule.permission)).not.toContain("bash")
    expect(policy.rules.every((rule) => Number.isInteger(rule.position))).toBe(true)
    expect(policy.policyBlock).toEqual(PolicyBlock.DEFAULTS)
  })

  it("never returns another role's policy or a foreign tenant's policy", async () => {
    const policy = await policyOf(await fetchPolicy())
    const ids = policy.rules.map((rule) => rule.ruleId)
    expect(ids).not.toContain("r-other")
    expect(ids).not.toContain("r-foreign")
    expect(policy.controls.map((control) => control.id)).not.toContain("maximum_restriction")
  })

  it("gives a caller who is not a user of this tenant only the organisation-wide policy", async () => {
    callerUser = null
    matchedRoles = []
    const policy = await policyOf(await fetchPolicy())
    expect(policy.controls.map((control) => control.id)).toEqual(["read_only"])
    expect(policy.rules.map((rule) => rule.ruleId)).toEqual(["r-fetch"])
  })

  it("carries the policy's end the turn choice only when policies may override the default", async () => {
    blockSettings = { ...PolicyBlock.DEFAULTS, allowPolicyOverride: true }
    const policy = await policyOf(await fetchPolicy())
    expect(policy.rules.find((rule) => rule.ruleId === "r-fetch")?.onBlock).toBe("end_turn")
    expect(policy.policyBlock.allowPolicyOverride).toBe(true)
  })
})
