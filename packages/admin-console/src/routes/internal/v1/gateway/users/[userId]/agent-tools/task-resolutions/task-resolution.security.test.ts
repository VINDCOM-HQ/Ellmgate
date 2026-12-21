import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const HOME_TENANT = "a1000000-0000-4000-8000-000000000001"
const CALLER_USER = "d1000000-0000-4000-8000-000000000001"
const CALLER_ROLE = "e1000000-0000-4000-8000-000000000001"

type PlanScope = { tenantId: string; roleIds: readonly string[]; callerPersonaName: string; providerId: string; modelId: string }

let serviceAuthorised = true
let toolOffered = true
let policyPermits = true
let personaTenants: string[] = []
let userLookups: Array<[string, string]> = []
let planScopes: PlanScope[] = []
let planRefusal: ApiError | null = null

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    if (!serviceAuthorised || request.headers.get("authorization") !== "Bearer service") {
      throw new ApiError(401, "unauthorized")
    }
  },
}))
import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  gatewayDeploymentTenantId: async () => HOME_TENANT,
}))
mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async (tenantId: string, userId: string) => {
    userLookups.push([tenantId, userId])
    if (userId === "stranger") throw new ApiError(404, "user not found")
    return { id: CALLER_USER }
  },
  resolveDbUserIdForTenant: async () => CALLER_USER,
}))
const actualRoles = await import("#lib/server/gateway-roles.ts")
mock.module("#lib/server/gateway-roles.ts", () => ({
  ...actualRoles,
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: () => null,
  resolveEffectiveRoleIds: async () => [CALLER_ROLE],
}))
const actualCallerPolicy = await import("#lib/server/gateway-agent-tools/caller-policy.ts")
mock.module("#lib/server/gateway-agent-tools/caller-policy.ts", () => ({
  ...actualCallerPolicy,
  resolveCallerPersona: async (tenantId: string, name: string) => {
    personaTenants.push(tenantId)
    return { kind: "persona", name, mode: "primary", permission: {} }
  },
  loadGatewayToolRules: async () => [],
}))
const actualResolve = await import("#lib/server/gateway-agent-tools/resolve.ts")
mock.module("#lib/server/gateway-agent-tools/resolve.ts", () => ({
  ...actualResolve,
  gatewayToolOffered: () => toolOffered,
}))
const actualPermissions = await import("#lib/server/gateway-agent-tools/permissions.ts")
mock.module("#lib/server/gateway-agent-tools/permissions.ts", () => ({
  ...actualPermissions,
  policyPermitsCall: () => policyPermits,
}))
const actualSubagent = await import("#lib/server/gateway-agent-tools/subagent-task.ts")
mock.module("#lib/server/gateway-agent-tools/subagent-task.ts", () => ({
  ...actualSubagent,
  resolveSubagentTaskPlan: async (scope: PlanScope) => {
    planScopes.push(scope)
    if (planRefusal) throw planRefusal
    return { subagentType: "explore", systemPrompt: "You explore.", userContent: "[Task: Look]\n\nLook around" }
  },
}))

const route = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

const PATH = "/internal/v1/gateway/users/u/agent-tools/task-resolutions"
const ARGUMENTS = JSON.stringify({ description: "Look", prompt: "Look around", subagent_type: "explore" })
const VALID = { arguments: ARGUMENTS, personaName: "build", providerId: "openai", modelId: "gpt-5" }

function resolve(body: Record<string, unknown>, init: { headers?: Record<string, string>; userId?: string } = {}) {
  const userId = init.userId ?? "u"
  return route.POST({
    request: new Request(`http://localhost/internal/v1/gateway/users/${userId}/agent-tools/task-resolutions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer service", ...init.headers },
      body: JSON.stringify(body),
    }),
    params: { userId },
  } as never)
}

describe("the sub-agent task resolution route", () => {
  beforeEach(() => {
    serviceAuthorised = true
    toolOffered = true
    policyPermits = true
    personaTenants = []
    userLookups = []
    planScopes = []
    planRefusal = null
  })

  it("returns the resolved plan and never a provider reply", async () => {
    const response = await resolve(VALID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: { subagentType: "explore", systemPrompt: "You explore.", userContent: "[Task: Look]\n\nLook around" },
    })
    expect(planScopes).toEqual([
      { tenantId: HOME_TENANT, roleIds: [CALLER_ROLE], callerPersonaName: "build", providerId: "openai", modelId: "gpt-5" },
    ])
  })

  it("401 without the gateway service credential", async () => {
    serviceAuthorised = false
    expect((await resolve(VALID)).status).toBe(401)
    expect(planScopes).toEqual([])
  })

  it("CSRF: a browser session cookie never authorises the route", async () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
    const response = await route.POST({
      request: new Request(`http://localhost${PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "session=s", "x-csrf-token": "t" },
        body: JSON.stringify(VALID),
      }),
      params: { userId: "u" },
    } as never)
    expect(response.status).toBe(401)
    expect(planScopes).toEqual([])
  })

  it("403 when the persona is not offered the task tool", async () => {
    toolOffered = false
    expect((await resolve(VALID)).status).toBe(403)
    expect(planScopes).toEqual([])
  })

  it("403 when the caller's tool policy denies this sub-agent", async () => {
    policyPermits = false
    expect((await resolve(VALID)).status).toBe(403)
    expect(planScopes).toEqual([])
  })

  it("passes on a refusal from the delegation checks without detail", async () => {
    planRefusal = new ApiError(403, "Delegation to this sub-agent is not permitted", "forbidden")
    const response = await resolve(VALID)
    expect(response.status).toBe(403)
  })

  it("IDOR: the persona and the user resolve only in the deployment tenant", async () => {
    await resolve(VALID)
    expect(personaTenants).toEqual([HOME_TENANT])
    expect(userLookups).toEqual([[HOME_TENANT, "u"]])
    const smuggled = await resolve({ ...VALID, tenantId: "f0000000-0000-4000-8000-000000000001" })
    expect(smuggled.status).toBe(400)
    expect(personaTenants).toEqual([HOME_TENANT])
  })

  it("IDOR: a user outside the deployment tenant gets no plan", async () => {
    const response = await resolve(VALID, { userId: "stranger" })
    expect(response.status).toBe(404)
    expect(planScopes).toEqual([])
  })

  it("rejects missing, empty, oversized and unknown fields", async () => {
    const refused = [
      {},
      { ...VALID, arguments: "" },
      { ...VALID, arguments: "x".repeat(100_001) },
      { ...VALID, personaName: "" },
      { ...VALID, personaName: "   " },
      { ...VALID, personaName: "p".repeat(129) },
      { ...VALID, providerId: undefined },
      { ...VALID, modelId: "" },
      { ...VALID, modelId: "m".repeat(256) },
      { ...VALID, tool: "task" },
      { ...VALID, stream: true },
    ]
    for (const body of refused) {
      expect((await resolve(body)).status).toBe(400)
    }
    expect(planScopes).toEqual([])
  })
})
