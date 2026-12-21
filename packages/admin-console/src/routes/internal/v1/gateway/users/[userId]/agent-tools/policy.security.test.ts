import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const ROLE = "c1000000-0000-4000-8000-000000000001"
const OTHER_ROLE = "c2000000-0000-4000-8000-000000000002"
const UNRESTRICTED_ROLE = "c3000000-0000-4000-8000-000000000003"
const CALLER_USER = "d1000000-0000-4000-8000-000000000001"
const OTHER_USER = "d2000000-0000-4000-8000-000000000002"

let serviceAuthorised = true
let matchedRoles: string[] = [ROLE]
let callerUser: string | null = CALLER_USER
const executed: string[] = []

const tables = {
  tenant: [
    { id: HOME_TENANT_ID, defaultAgents: { webui: "researcher" }, defaultPersonaName: "build" },
    { id: FOREIGN_TENANT_ID, defaultAgents: {}, defaultPersonaName: null },
  ],
  agent_persona: [
    { tenantId: HOME_TENANT_ID, name: "researcher", mode: "primary", enabled: true, hidden: false, permission: {} },
    {
      tenantId: HOME_TENANT_ID,
      name: "quiet",
      mode: "primary",
      enabled: true,
      hidden: false,
      permission: { "*": "deny" },
    },
    { tenantId: HOME_TENANT_ID, name: "retired", mode: "primary", enabled: false, hidden: false, permission: {} },
    { tenantId: FOREIGN_TENANT_ID, name: "outsider", mode: "primary", enabled: true, hidden: false, permission: {} },
  ],
  policy: [
    {
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 0,
      roleIds: [],
      rules: [{ permission: "websearch", pattern: "*", action: "ask" }],
    },
    {
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 1,
      roleIds: [OTHER_ROLE],
      rules: [{ permission: "webfetch", pattern: "*", action: "deny" }],
    },
    {
      tenantId: FOREIGN_TENANT_ID,
      enabled: true,
      priority: 0,
      roleIds: [],
      rules: [{ permission: "*", pattern: "*", action: "deny" }],
    },
  ],
  tool_permission: [] as Record<string, unknown>[],
}
const fake = createFakeDb(tables)

let deploymentConfigured = true

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!serviceAuthorised) throw new ApiError(401, "unauthorized")
  },
}))
import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  gatewayDeploymentTenantId: async () => {
    if (!deploymentConfigured) throw new ApiError(503, "Deployment tenant is not configured")
    return HOME_TENANT_ID
  },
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
const actualDepartments = await import("#lib/server/department-utils.ts")
mock.module("#lib/server/department-utils.ts", () => ({
  ...actualDepartments,
  resolvePrimaryDepartmentAt: async () => null,
}))
const actualExecute = await import("#lib/server/gateway-agent-tools/execute.ts")
mock.module("#lib/server/gateway-agent-tools/execute.ts", () => ({
  ...actualExecute,
  isGatewayToolTenantEnabled: async () => true,
  executeGatewayAgentTool: async (tool: string) => {
    executed.push(tool)
    return "ok"
  },
}))

const list = await import("./+server")
const call = await import("./calls/+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

function listTools(persona?: string) {
  const query = persona === undefined ? "" : `?personaName=${encodeURIComponent(persona)}`
  const url = `http://localhost/internal/v1/gateway/users/u/agent-tools${query}`
  return list.GET({ request: new Request(url), url: new URL(url), params: { userId: "u" } } as never)
}

function callTool(body: Record<string, unknown>) {
  const url = `http://localhost/internal/v1/gateway/users/u/agent-tools/calls`
  return call.POST({
    request: new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { userId: "u" },
  } as never)
}

async function toolNames(response: Response): Promise<string[]> {
  const body = { tools: ((await response.json()) as { data: { function: { name: string } }[] }).data }
  return body.tools.map((tool) => tool.function.name).sort()
}

describe("gateway agent tools follow the console policies", () => {
  beforeEach(() => {
    serviceAuthorised = true
    matchedRoles = [ROLE]
    callerUser = CALLER_USER
    executed.length = 0
  })

  it("returns 401 without the gateway service token", async () => {
    serviceAuthorised = false
    expect((await listTools()).status).toBe(401)
    expect((await callTool({ tool: "webfetch", arguments: "{}" })).status).toBe(401)
    expect(executed).toEqual([])
  })

  it("authorises only the service bearer token; a cookie session with a CSRF token never reaches a tool", async () => {
    const base = `/internal/v1/gateway/users/u/agent-tools`
    expect(requiresCsrfCheck(base, "GET")).toBe(false)
    expect(requiresCsrfCheck(`${base}/call`, "POST")).toBe(true)
    serviceAuthorised = false
    const url = `http://localhost${base}/call`
    const cookieOnly = await call.POST({
      request: new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "__session=abc", "x-csrf-token": "abc" },
        body: JSON.stringify({ tool: "webfetch", arguments: "{}" }),
      }),
      params: { userId: "u" },
    } as never)
    expect(cookieOnly.status).toBe(401)
    expect(executed).toEqual([])
  })

  it("offers a tool the policy asks about, leaving the prompt to the gateway, and never one it denies", async () => {
    expect(await toolNames(await listTools())).toEqual(["webfetch", "websearch"])
    matchedRoles = [OTHER_ROLE]
    expect(await toolNames(await listTools())).toEqual(["websearch"])
  })

  it("refuses a call to a tool the policy denies with 403", async () => {
    matchedRoles = [OTHER_ROLE]
    const response = await callTool({ tool: "webfetch", arguments: "{}" })
    expect(response.status).toBe(403)
    expect(executed).toEqual([])
  })

  it("runs a call the policy asks about, which the gateway has already put to the person", async () => {
    const response = await callTool({ tool: "websearch", arguments: JSON.stringify({ query: "x" }) })
    expect(response.status).toBe(200)
    expect(executed).toEqual(["websearch"])
  })

  it("uses the web chat default persona when none is named", async () => {
    tables.tenant[0] = { ...tables.tenant[0]!, defaultAgents: { webui: "quiet" } }
    try {
      expect(await toolNames(await listTools())).toEqual([])
      expect((await callTool({ tool: "webfetch", arguments: "{}" })).status).toBe(403)
    } finally {
      tables.tenant[0] = { ...tables.tenant[0]!, defaultAgents: { webui: "researcher" } }
    }
  })

  it("offers nothing for a disabled or unknown persona", async () => {
    expect(await toolNames(await listTools("retired"))).toEqual([])
    expect(await toolNames(await listTools("ghost"))).toEqual([])
    expect((await callTool({ tool: "webfetch", personaName: "retired" })).status).toBe(403)
  })

  it("never applies another tenant's persona or policy (IDOR)", async () => {
    expect(await toolNames(await listTools("outsider"))).toEqual([])
  })

  it("fails closed before a deployment tenant is configured", async () => {
    deploymentConfigured = false
    try {
      expect((await listTools()).status).toBe(503)
      expect((await callTool({ tool: "webfetch", arguments: "{}" })).status).toBe(503)
      expect(executed).toEqual([])
    } finally {
      deploymentConfigured = true
    }
  })

  it("validates the persona name and the call body", async () => {
    expect((await listTools("a".repeat(129))).status).toBe(400)
    expect((await callTool({ tool: "" })).status).toBe(400)
    expect((await callTool({ tool: "webfetch", arguments: "x".repeat(100_001) })).status).toBe(400)
    expect((await callTool({ tool: "not_a_tool" })).status).toBe(404)
  })

  it("applies role-bound tool permission rows only to members of that role", async () => {
    tables.tool_permission.push({
      tenantId: HOME_TENANT_ID,
      roleId: ROLE,
      toolId: "webfetch",
      action: "deny",
      pattern: null,
      priority: 0,
    })
    try {
      expect(await toolNames(await listTools())).toEqual(["websearch"])
      matchedRoles = [UNRESTRICTED_ROLE]
      expect(await toolNames(await listTools())).toEqual(["webfetch", "websearch"])
    } finally {
      tables.tool_permission.length = 0
    }
  })

  it("lets a role policy override a global policy at the same priority, and offers both ask actions", async () => {
    for (const [action, offered] of [
      ["allow", true],
      ["ask_allow_session", true],
      ["ask", true],
      ["deny", false],
    ] as const) {
      tables.policy.push({
        tenantId: HOME_TENANT_ID,
        enabled: true,
        priority: 0,
        roleIds: [ROLE],
        rules: [{ permission: "websearch", pattern: "*", action }],
      })
      try {
        expect((await toolNames(await listTools())).includes("websearch")).toBe(offered)
        matchedRoles = [OTHER_ROLE]
        expect((await toolNames(await listTools())).includes("websearch")).toBe(true)
      } finally {
        tables.policy.pop()
        matchedRoles = [ROLE]
      }
    }
  })

  it("lets a higher-priority global policy override a lower-priority role policy", async () => {
    tables.policy.push(
      {
        tenantId: HOME_TENANT_ID,
        enabled: true,
        priority: 0,
        roleIds: [ROLE],
        rules: [{ permission: "websearch", pattern: "*", action: "allow" }],
      },
      {
        tenantId: HOME_TENANT_ID,
        enabled: true,
        priority: 5,
        roleIds: [],
        rules: [{ permission: "websearch", pattern: "*", action: "deny" }],
      },
    )
    try {
      expect(await toolNames(await listTools())).toEqual(["webfetch"])
    } finally {
      tables.policy.splice(-2, 2)
    }
  })

  it("resolves the organisation default persona when the web chat has no explicit default", async () => {
    tables.tenant[0] = { ...tables.tenant[0]!, defaultAgents: {}, defaultPersonaName: "quiet" }
    try {
      expect(await toolNames(await listTools())).toEqual([])
      expect((await callTool({ tool: "webfetch", arguments: "{}" })).status).toBe(403)
    } finally {
      tables.tenant[0] = { ...tables.tenant[0]!, defaultAgents: { webui: "researcher" }, defaultPersonaName: "build" }
    }
  })

  it("applies a user-targeted policy only to the listed user, over role and global policies", async () => {
    tables.policy.push(
      {
        tenantId: HOME_TENANT_ID,
        enabled: true,
        priority: 0,
        roleIds: [],
        userIds: [CALLER_USER],
        rules: [{ permission: "websearch", pattern: "*", action: "allow" }],
      },
      {
        tenantId: HOME_TENANT_ID,
        enabled: true,
        priority: 0,
        roleIds: [ROLE],
        userIds: [],
        rules: [{ permission: "websearch", pattern: "*", action: "deny" }],
      },
    )
    try {
      expect(await toolNames(await listTools())).toEqual(["webfetch", "websearch"])
      expect((await callTool({ tool: "websearch", arguments: "{}" })).status).toBe(200)
      callerUser = OTHER_USER
      expect(await toolNames(await listTools())).toEqual(["webfetch"])
      callerUser = null
      expect(await toolNames(await listTools())).toEqual(["webfetch"])
    } finally {
      tables.policy.splice(-2, 2)
      executed.length = 0
    }
  })

  it("offers a tool whose policy allows only listed URLs and hands the gateway the rules that decide each call", async () => {
    tables.policy.push({
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 2,
      roleIds: [],
      rules: [
        { ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e3a01", permission: "webfetch", pattern: "*", action: "deny" },
        {
          ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e3a02",
          permission: "webfetch",
          pattern: "https://docs.example.com/*",
          action: "allow",
        },
        { ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e3a03", permission: "bash", pattern: "*", action: "deny" },
      ],
    })
    try {
      const body = (await (await listTools()).json()) as {
        data: { function: { name: string }; policyRules: { permission: string; pattern: string; action: string }[] }[]
      }
      const webfetch = body.data.find((tool) => tool.function.name === "webfetch")
      expect(webfetch?.policyRules).toEqual([
        { ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e3a01", permission: "webfetch", pattern: "*", action: "deny" },
        {
          ruleId: "019b0a52-7c00-7a3e-9d41-5b2f8c6e3a02",
          permission: "webfetch",
          pattern: "https://docs.example.com/*",
          action: "allow",
        },
      ])
      expect(body.data.every((tool) => tool.policyRules.every((rule) => "ruleId" in rule))).toBe(true)
      matchedRoles = [OTHER_ROLE]
      expect(await toolNames(await listTools())).toEqual(["webfetch", "websearch"])
    } finally {
      tables.policy.pop()
    }
  })

  it("withholds a tool whose policy denies every call even when an earlier rule allowed listed URLs", async () => {
    tables.policy.push({
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 2,
      roleIds: [],
      rules: [{ permission: "webfetch", pattern: "https://docs.example.com/*", action: "allow" }],
    })
    try {
      matchedRoles = [OTHER_ROLE]
      expect(await toolNames(await listTools())).toEqual(["webfetch", "websearch"])
      tables.policy.push({
        tenantId: HOME_TENANT_ID,
        enabled: true,
        priority: 3,
        roleIds: [],
        rules: [{ permission: "webfetch", pattern: "*", action: "deny" }],
      })
      expect(await toolNames(await listTools())).toEqual(["websearch"])
      tables.policy.pop()
    } finally {
      tables.policy.pop()
    }
  })

  it("decides a task call by the sub-agent the policy lists, refusing the rest with 403", async () => {
    tables.policy.push({
      tenantId: HOME_TENANT_ID,
      enabled: true,
      priority: 2,
      roleIds: [],
      rules: [
        { permission: "task", pattern: "*", action: "deny" },
        { permission: "task", pattern: "explore", action: "allow" },
        { permission: "task", pattern: "reviewer", action: "ask" },
      ],
    })
    try {
      const listed = await callTool({ tool: "task", arguments: JSON.stringify({ subagent_type: "explore" }) })
      expect(listed.status).toBe(200)
      const asked = await callTool({ tool: "task", arguments: JSON.stringify({ subagent_type: "reviewer" }) })
      expect(asked.status).toBe(200)
      expect(executed).toEqual(["task", "task"])
      for (const args of [JSON.stringify({ subagent_type: "general" }), "{}", "not json"]) {
        expect((await callTool({ tool: "task", arguments: args })).status).toBe(403)
      }
      expect(executed).toEqual(["task", "task"])
    } finally {
      tables.policy.pop()
      executed.length = 0
    }
  })

  it("runs an allowed tool", async () => {
    const response = await callTool({ tool: "task", arguments: "{}" })
    expect(response.status).toBe(200)
    expect(executed).toEqual(["task"])
  })
})
