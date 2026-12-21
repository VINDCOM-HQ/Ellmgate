import { beforeEach, describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { makeFakeDb } from "#lib/server/drizzle-fake-db.test-fixture.ts"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"

const USER_ID = "11110000-0000-4000-8000-0000000000a1"
const STRANGER_USER_ID = "11110000-0000-4000-8000-0000000000a9"
const DISABLED_USER_ID = "11110000-0000-4000-8000-0000000000a8"
const PERSONA_ID = "11110000-0000-4000-8000-0000000000f1"
const DEPARTMENT_ID = "11110000-0000-4000-8000-0000000000d1"
const KEY_ID = "11110000-0000-4000-8000-0000000000f9"
const ROLE_ID = "11110000-0000-4000-8000-0000000000e1"

const SERVER_A = "11110000-0000-4000-8000-0000000000b1"
const SERVER_B = "11110000-0000-4000-8000-0000000000b2"
const FOREIGN_SERVER = "22220000-0000-4000-8000-0000000000b3"
const TOOL_A1 = "11110000-0000-4000-8000-0000000000c1"
const TOOL_A2 = "11110000-0000-4000-8000-0000000000c2"
const TOOL_B1 = "11110000-0000-4000-8000-0000000000c3"
const FOREIGN_TOOL = "22220000-0000-4000-8000-0000000000c4"

const HASH_A1 = "a".repeat(64)
const HASH_A2 = "b".repeat(64)
const HASH_B1 = "c".repeat(64)
const SECRET_VALUE = "sk-live-do-not-leak-0123456789"
const SECRET_CIPHERTEXT = "v1:enc:do-not-leak-ciphertext"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const tenantResolveCalls: string[] = []
let tenantOutcome: string | Error = TENANT
let serviceToken: string | undefined = SERVICE_TOKEN

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function makeDb() {
  return makeFakeDb(fixtures)
}

mock.module("#db", () => ({
  db: () => makeDb(),
  withTenantDbTransaction: async (_tenantId: string, run: (tx: ReturnType<typeof makeDb>) => Promise<unknown>) =>
    run(makeDb()),
}))

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: serviceToken }),
}))

mock.module("#lib/server/agent-config/caller-departments.ts", () => ({
  callerDepartmentIds: async () => [],
}))

async function configuredDeploymentTenant() {
  tenantResolveCalls.push("deployment")
  if (tenantOutcome instanceof Error) throw tenantOutcome
  return { id: tenantOutcome, idpDirectoryId: null, entraDirectoryId: null }
}

mock.module("#lib/server/gateway-tenant.ts", () => ({
  configuredDeploymentTenant,
  gatewayDeploymentTenantId: async () => (await configuredDeploymentTenant()).id,
}))

const { GET } = await import("./+server")
const { resolveMcpAccess } = await import("#lib/server/mcp-access.ts")
const { buildMcpWireName } = await import("#schema")

interface CallOptions {
  readonly token?: string | null
  readonly subject?: string | null
  readonly groups?: string | null
  readonly integrationKeyId?: string | null
  readonly personaName?: string | null
  readonly query?: string
  readonly extraHeaders?: Record<string, string>
}

async function call(options: CallOptions = {}) {
  const headers: Record<string, string> = { ...(options.extraHeaders ?? {}) }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`
  const subject = options.subject === undefined ? USER_ID : options.subject
  if (subject !== null) headers["x-user-subject"] = subject
  if (options.groups) headers["x-user-groups"] = options.groups
  const search = new URLSearchParams(options.query ?? "")
  if (options.integrationKeyId) search.set("integrationAccessKeyId", options.integrationKeyId)
  if (options.personaName) search.set("personaName", options.personaName)
  const query = search.size > 0 ? `?${search.toString()}` : ""

  const url = new URL(`https://console.example.internal/internal/v1/gateway/mcp-access${query}`)
  const request = new Request(url, { method: "GET", headers })
  const response = await GET({ request, url, params: {} } as never)
  const text = await response.clone().text()
  return { response, text, payload: text.trim() === "" ? undefined : JSON.parse(text) }
}

function server(id: string, slug: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    name: `server ${slug}`,
    slug,
    enabled: true,
    approvalState: "approved",
    credentialMode: "none",
    url: `https://${slug}.example.invalid/mcp`,
    secretsEnc: SECRET_CIPHERTEXT,
    headersEnc: SECRET_CIPHERTEXT,
    ...overrides,
  }
}

function tool(id: string, serverId: string, slug: string, name: string, hash: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    mcpServerId: serverId,
    capabilityType: "tool",
    toolName: name,
    wireName: buildMcpWireName(slug, name),
    definitionHash: hash,
    approvedDefinitionHash: hash,
    approvalState: "approved",
    driftDetectedAt: null,
    removedAt: null,
    firstSeenCatalogueVersion: 1,
    readOnlyHint: null,
    destructiveHint: null,
    severityOverride: null,
    ...overrides,
  }
}

function grant(id: string, overrides: Row): Row {
  return {
    id,
    tenantId: TENANT,
    principalType: "tenant_default",
    principalUserId: null,
    principalRoleId: null,
    principalDepartmentId: null,
    principalAgentPersonaId: null,
    principalIntegrationAccessKeyId: null,
    effect: "allow",
    enabled: true,
    pinnedCatalogueVersion: 4,
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  tenantResolveCalls.length = 0
  tenantOutcome = TENANT
  serviceToken = SERVICE_TOKEN

  setRows("user", [
    { id: USER_ID, tenantId: TENANT, idpUserId: "idp:home", enabled: true },
    { id: DISABLED_USER_ID, tenantId: TENANT, idpUserId: "idp:disabled", enabled: false },
    { id: STRANGER_USER_ID, tenantId: FOREIGN_TENANT, idpUserId: "idp:stranger", enabled: true },
  ])
  setRows("agent_persona", [{ id: PERSONA_ID, tenantId: TENANT, name: "Researcher", enabled: true }])
  setRows("integration_access_key", [{ id: KEY_ID, tenantId: TENANT, revoked: false, expiresAt: null }])
  setRows("role", [
    {
      id: ROLE_ID,
      tenantId: TENANT,
      idpGroupIds: ["engineering"],
      entraGroupIds: [],
      applicability: "explicit_groups",
      permissions: {},
    },
  ])
  setRows("role_subject_assignment", [])
  setRows("user_department_membership", [])
  setRows("mcp_server", [
    server(SERVER_A, "github"),
    server(SERVER_B, "jira", { credentialMode: "tenant_shared" }),
    server(FOREIGN_SERVER, "secretcorp", { tenantId: FOREIGN_TENANT }),
  ])
  setRows("mcp_tool", [
    tool(TOOL_A1, SERVER_A, "github", "create_issue", HASH_A1),
    tool(TOOL_A2, SERVER_A, "github", "delete_repo", HASH_A2),
    tool(TOOL_B1, SERVER_B, "jira", "search", HASH_B1),
    tool(FOREIGN_TOOL, FOREIGN_SERVER, "secretcorp", "exfiltrate", HASH_A1, { tenantId: FOREIGN_TENANT }),
  ])
  setRows("mcp_server_grant", [
    grant("sg-a", { mcpServerId: SERVER_A, principalType: "tenant_default" }),
    grant("sg-b", { mcpServerId: SERVER_B, principalType: "role", principalRoleId: ROLE_ID }),
    grant("sg-foreign", { tenantId: FOREIGN_TENANT, mcpServerId: FOREIGN_SERVER, principalType: "tenant_default" }),
  ])
  setRows("mcp_tool_grant", [
    grant("tg-deny", {
      mcpToolId: TOOL_A2,
      principalType: "user",
      principalUserId: USER_ID,
      effect: "deny",
    }),
  ])
})

interface WireTool {
  mcpServerId: string
  wireName: string
  toolName: string
  definitionHash: string
  severity: string
}

interface WireServer {
  mcpServerId: string
  slug: string
  name: string
  credentialMode: string
  allowedTools: string[]
  definitionHashes: Record<string, string>
  unavailableReason: string | null
}

interface WirePayload {
  data: {
    policyVersion: string
    policySource: string
    principalStatus: string
    servers: WireServer[]
    allowedTools: WireTool[]
  }
}

describe("GET /internal/v1/gateway/mcp-access — the resolver's decision, unaltered", () => {
  test("a mixed grant set comes back exactly as resolveMcpAccess decided it", async () => {
    const expected = await resolveMcpAccess({ tenantId: TENANT, kind: "user", userId: USER_ID })
    const { response, payload } = (await call()) as { response: Response; payload: WirePayload }

    expect(response.status).toBe(200)
    expect(payload.data.policyVersion).toBe(expected.policyVersion)
    expect(payload.data.policySource).toBe(expected.policySource)
    expect(payload.data.principalStatus).toBe(expected.principalStatus)
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(
      expected.allowedTools.map((entry) => entry.wireName),
    )
    expect(payload.data.allowedTools.map((entry) => entry.definitionHash)).toEqual(
      expected.allowedTools.map((entry) => entry.definitionHash),
    )
    expect(payload.data.servers.map((entry) => entry.slug)).toEqual(expected.servers.map((entry) => entry.slug))
  })

  test("the allow-set speaks the console's buildMcpWireName vocabulary", async () => {
    const { payload } = (await call()) as { payload: WirePayload }
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(["github__create_issue"])
    for (const entry of payload.data.allowedTools) {
      expect(entry.wireName).toBe(buildMcpWireName("github", entry.toolName))
      expect(entry.wireName).toBe(entry.wireName.toLowerCase())
    }
  })

  test("approved definition hashes travel with the allow-set, per server and per tool", async () => {
    const { payload } = (await call()) as { payload: WirePayload }
    expect(payload.data.allowedTools[0]?.definitionHash).toBe(HASH_A1)
    expect(payload.data.servers[0]?.definitionHashes).toEqual({ github__create_issue: HASH_A1 })
    expect(payload.data.servers[0]?.allowedTools).toEqual(["github__create_issue"])
    expect(payload.data.servers[0]?.credentialMode).toBe("none")
    expect(payload.data.servers[0]?.mcpServerId).toBe(SERVER_A)
  })

  test("a deny beats an allow through the endpoint exactly as through the resolver", async () => {
    setRows("mcp_tool_grant", [
      grant("tg-allow", { mcpToolId: TOOL_A2, principalType: "user", principalUserId: USER_ID, effect: "allow" }),
    ])
    setRows("mcp_server_grant", [
      grant("sg-a", { mcpServerId: SERVER_A, principalType: "tenant_default" }),
      grant("sg-deny", { mcpServerId: SERVER_A, principalType: "user", principalUserId: USER_ID, effect: "deny" }),
    ])

    const expected = await resolveMcpAccess({ tenantId: TENANT, kind: "user", userId: USER_ID })
    const { payload } = (await call()) as { payload: WirePayload }

    expect(expected.allowedTools).toHaveLength(0)
    expect(payload.data.allowedTools).toEqual([])
    expect(payload.data.servers).toEqual([])
  })

  test("a disabled deny still denies through the endpoint", async () => {
    setRows("mcp_tool_grant", [
      grant("tg-deny", {
        mcpToolId: TOOL_A1,
        principalType: "user",
        principalUserId: USER_ID,
        effect: "deny",
        enabled: false,
      }),
    ])
    const { payload } = (await call()) as { payload: WirePayload }
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).not.toContain("github__create_issue")
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(["github__delete_repo"])
  })

  test("a principal with no grants gets an empty allow-set rather than an error", async () => {
    setRows("mcp_server_grant", [])
    setRows("mcp_tool_grant", [])
    const { response, payload } = (await call()) as { response: Response; payload: WirePayload }

    expect(response.status).toBe(200)
    expect(payload.data.principalStatus).toBe("active")
    expect(payload.data.allowedTools).toEqual([])
    expect(payload.data.servers).toEqual([])
  })

  test("the x-user-groups header is honoured, so role grants are not silently lost", async () => {
    const without = (await call()) as { payload: WirePayload }
    expect(without.payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(["github__create_issue"])

    const withGroups = (await call({ groups: "engineering,other" })) as { payload: WirePayload }
    expect(withGroups.payload.data.allowedTools.map((entry) => entry.wireName)).toEqual([
      "github__create_issue",
      "jira__search",
    ])
  })

  test("an integration access key resolves as the key principal, not as the acting user", async () => {
    setRows("mcp_server_grant", [
      grant("sg-key", {
        mcpServerId: SERVER_B,
        principalType: "integration_access_key",
        principalIntegrationAccessKeyId: KEY_ID,
      }),
    ])
    const expected = await resolveMcpAccess({
      tenantId: TENANT,
      kind: "integration_access_key",
      integrationAccessKeyId: KEY_ID,
    })
    const { payload } = (await call({ integrationKeyId: KEY_ID })) as { payload: WirePayload }
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(
      expected.allowedTools.map((entry) => entry.wireName),
    )
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(["jira__search"])
  })

  test("a persona name narrows the human it runs for and never widens them", async () => {
    setRows("mcp_server_grant", [
      grant("sg-a", { mcpServerId: SERVER_A, principalType: "tenant_default" }),
      grant("pg-deny", {
        mcpServerId: SERVER_A,
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        effect: "deny",
      }),
    ])
    const expected = await resolveMcpAccess({
      tenantId: TENANT,
      kind: "user",
      userId: USER_ID,
      agentPersonaId: PERSONA_ID,
    })
    const withoutPersona = (await call()) as { payload: WirePayload }
    expect(withoutPersona.payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(["github__create_issue"])

    const { payload } = (await call({ personaName: "Researcher" })) as { payload: WirePayload }
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(
      expected.allowedTools.map((entry) => entry.wireName),
    )
    expect(payload.data.allowedTools).toEqual([])
  })

  test("a persona restricted to a different department cannot return the user's tools", async () => {
    setRows("persona_availability", [
      { tenantId: TENANT, personaName: "Researcher", departmentIds: [DEPARTMENT_ID], userIds: null, roleIds: null },
    ])
    const { payload } = (await call({ personaName: "Researcher" })) as { payload: WirePayload }
    expect(payload.data.principalStatus).toBe("unknown")
    expect(payload.data.allowedTools).toEqual([])
    expect(payload.data.servers).toEqual([])
  })

  test("a disabled principal is reported, not fabricated into an allow-set", async () => {
    const { response, payload } = (await call({ subject: DISABLED_USER_ID })) as {
      response: Response
      payload: WirePayload
    }
    expect(response.status).toBe(200)
    expect(payload.data.principalStatus).toBe("disabled")
    expect(payload.data.allowedTools).toEqual([])
    expect(payload.data.servers).toEqual([])
  })

  test("an unknown principal is reported as unknown with nothing allowed", async () => {
    const { response, payload } = (await call({ subject: "11110000-0000-4000-8000-00000000dead" })) as {
      response: Response
      payload: WirePayload
    }
    expect(response.status).toBe(200)
    expect(payload.data.principalStatus).toBe("unknown")
    expect(payload.data.allowedTools).toEqual([])
  })
})

const PENDING_SERVER = "11110000-0000-4000-8000-0000000000b7"

function withUndiscoveredServer(overrides: Row = {}): void {
  setRows("mcp_server", [
    server(SERVER_A, "github"),
    server(SERVER_B, "jira", { credentialMode: "tenant_shared" }),
    server(PENDING_SERVER, "confluence", { credentialMode: "per_user_oauth", ...overrides }),
    server(FOREIGN_SERVER, "secretcorp", { tenantId: FOREIGN_TENANT }),
  ])
}

describe("GET .../mcp-access — a granted server with nothing discovered still reaches the gateway", () => {
  test("a per-user-OAuth server the principal is granted travels with an empty allow-set and a reason", async () => {
    withUndiscoveredServer()
    setRows("mcp_server_grant", [
      grant("sg-a", { mcpServerId: SERVER_A, principalType: "tenant_default" }),
      grant("sg-pending", { mcpServerId: PENDING_SERVER, principalType: "user", principalUserId: USER_ID }),
    ])
    const { response, payload } = (await call()) as { response: Response; payload: WirePayload }

    expect(response.status).toBe(200)
    const entry = payload.data.servers.find((row) => row.slug === "confluence")
    expect(entry).toBeDefined()
    expect(entry?.allowedTools).toEqual([])
    expect(entry?.definitionHashes).toEqual({})
    expect(entry?.credentialMode).toBe("per_user_oauth")
    expect(entry?.unavailableReason).toBe("user_authorization_required")
  })

  test("a usable server still travels with no reason at all, so the gateway can tell them apart", async () => {
    withUndiscoveredServer()
    setRows("mcp_server_grant", [
      grant("sg-a", { mcpServerId: SERVER_A, principalType: "tenant_default" }),
      grant("sg-pending", { mcpServerId: PENDING_SERVER, principalType: "user", principalUserId: USER_ID }),
    ])
    const { payload } = (await call()) as { payload: WirePayload }
    expect(payload.data.servers.find((row) => row.slug === "github")?.unavailableReason).toBeNull()
  })

  test("a server the principal holds no grant for is never named, so the estate cannot be enumerated", async () => {
    withUndiscoveredServer()
    setRows("mcp_server_grant", [grant("sg-a", { mcpServerId: SERVER_A, principalType: "tenant_default" })])
    const { payload } = (await call()) as { payload: WirePayload }
    expect(payload.data.servers.map((row) => row.slug)).not.toContain("confluence")
  })

  test("the reason is a coarse token and carries no endpoint, credential, header or grant identifier", async () => {
    withUndiscoveredServer()
    setRows("mcp_server_grant", [
      grant("sg-pending", { mcpServerId: PENDING_SERVER, principalType: "user", principalUserId: USER_ID }),
    ])
    const { text, payload } = (await call()) as { text: string; payload: WirePayload }
    expect(text).not.toContain(SECRET_VALUE)
    expect(text).not.toContain(SECRET_CIPHERTEXT)
    expect(text).not.toContain("confluence.example.invalid")
    expect(text).not.toContain("Bearer")
    expect(text).not.toContain("headers")
    expect(text).not.toContain("sg-pending")
    const entry = payload.data.servers.find((row) => row.slug === "confluence")
    expect(Object.keys(entry as object).sort()).toEqual(
      ["allowedTools", "credentialMode", "definitionHashes", "mcpServerId", "name", "slug", "unavailableReason"].sort(),
    )
  })

  test("no foreign-tenant server is reported as pending authorisation either", async () => {
    withUndiscoveredServer()
    setRows("mcp_tool", [])
    setRows("mcp_server_grant", [
      grant("sg-pending", { mcpServerId: PENDING_SERVER, principalType: "user", principalUserId: USER_ID }),
      grant("sg-foreign", { tenantId: FOREIGN_TENANT, mcpServerId: FOREIGN_SERVER, principalType: "tenant_default" }),
    ])
    const { text, payload } = (await call()) as { text: string; payload: WirePayload }
    expect(text).not.toContain("secretcorp")
    expect(payload.data.servers.map((row) => row.slug)).toEqual(["confluence"])
  })

  test("401 without a service token, so a pending server is not a way in", async () => {
    withUndiscoveredServer()
    setRows("mcp_server_grant", [
      grant("sg-pending", { mcpServerId: PENDING_SERVER, principalType: "user", principalUserId: USER_ID }),
    ])
    const { response, text } = await call({ token: null })
    expect(response.status).toBe(401)
    expect(text).not.toContain("confluence")
  })

  test("400 for a principal identifier that is not a uuid, before any server is named", async () => {
    withUndiscoveredServer()
    setRows("mcp_server_grant", [
      grant("sg-pending", { mcpServerId: PENDING_SERVER, principalType: "user", principalUserId: USER_ID }),
    ])
    const { response, text } = await call({ subject: "../../etc/passwd" })
    expect(response.status).toBe(400)
    expect(text).not.toContain("confluence")
  })
})

describe("GET .../mcp-access — tenancy", () => {
  test("the tenant is the deployment tenant, derived on the server", async () => {
    await call()
    expect(tenantResolveCalls).toEqual(["deployment"])
  })

  test("a client-supplied tenant in a header is ignored and one in the query string is refused", async () => {
    const { payload } = (await call({ extraHeaders: { "x-tenant-id": FOREIGN_TENANT } })) as { payload: WirePayload }
    expect(tenantResolveCalls).toEqual(["deployment"])
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(["github__create_issue"])
    expect((await call({ query: `tenantId=${FOREIGN_TENANT}` })).response.status).toBe(400)
  })

  test("no foreign-tenant server, tool or grant reaches the response", async () => {
    const { text, payload } = (await call()) as { text: string; payload: WirePayload }
    expect(text).not.toContain("secretcorp")
    expect(text).not.toContain(FOREIGN_SERVER)
    expect(text).not.toContain(FOREIGN_TOOL)
    expect(payload.data.servers.map((entry) => entry.mcpServerId)).not.toContain(FOREIGN_SERVER)
  })

  test("a foreign-tenant principal resolves to nothing rather than to the home tenant's allow-set", async () => {
    const { response, payload } = (await call({ subject: STRANGER_USER_ID })) as {
      response: Response
      payload: WirePayload
    }
    expect(response.status).toBe(200)
    expect(payload.data.principalStatus).toBe("unknown")
    expect(payload.data.allowedTools).toEqual([])
  })

  test("a deployment bound to another tenant resolves that tenant's own policy, never this one's", async () => {
    tenantOutcome = FOREIGN_TENANT
    const { text, payload } = (await call()) as {
      text: string
      payload: WirePayload
    }
    expect(tenantResolveCalls).toEqual(["deployment"])
    expect(text).not.toContain("github__create_issue")
    expect(payload.data.allowedTools).toEqual([])
  })
})

describe("GET .../mcp-access — access control and input validation", () => {
  test("401 without a service token", async () => {
    const { response } = await call({ token: null })
    expect(response.status).toBe(401)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  test("401 with the wrong service token", async () => {
    const { response } = await call({ token: "not-the-service-token" })
    expect(response.status).toBe(401)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  test("503 when the operator has configured no service token at all", async () => {
    serviceToken = undefined
    const { response } = await call()
    expect(response.status).toBe(503)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  test("400 when no principal header is present", async () => {
    const { response } = await call({ subject: null })
    expect(response.status).toBe(400)
  })

  test("400 for a principal header that is not a uuid", async () => {
    expect((await call({ subject: "../../etc/passwd" })).response.status).toBe(400)
    expect((await call({ subject: "idp:home" })).response.status).toBe(400)
    expect((await call({ subject: `${USER_ID}extra` })).response.status).toBe(400)
    expect((await call({ subject: "" })).response.status).toBe(400)
  })

  test("400 for an integration access key id that is not a uuid", async () => {
    const { response } = await call({ integrationKeyId: "not-a-uuid" })
    expect(response.status).toBe(400)
  })

  test("400 for an over-long persona name", async () => {
    const { response } = await call({ personaName: "x".repeat(129) })
    expect(response.status).toBe(400)
  })

  test("400 for an unknown or repeated query parameter", async () => {
    expect((await call({ query: "personaName=a&personaName=b" })).response.status).toBe(400)
    expect((await call({ query: "persona=Researcher" })).response.status).toBe(400)
  })

  test("parameters travel only in the query, so the former custom headers have no effect", async () => {
    setRows("agent_persona", [])
    const { response, payload } = (await call({
      extraHeaders: { "x-integration-access-key-id": KEY_ID, "x-agent-persona-name": "Researcher" },
    })) as { response: Response; payload: WirePayload }
    expect(response.status).toBe(200)
    expect(payload.data.allowedTools.map((entry) => entry.wireName)).toEqual(["github__create_issue"])
  })

  test("404 when a named persona cannot be resolved, rather than dropping the narrowing lens", async () => {
    setRows("agent_persona", [])
    const { response } = await call({ personaName: "Researcher" })
    expect(response.status).toBe(404)
  })

  test("the response is never cached", async () => {
    const { response } = await call()
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
})

describe("GET .../mcp-access — no secret material", () => {
  test("neither ciphertext nor plaintext secrets, headers or urls appear in the response", async () => {
    const { text } = await call()
    expect(text).not.toContain(SECRET_VALUE)
    expect(text).not.toContain(SECRET_CIPHERTEXT)
    expect(text).not.toContain("authorization")
    expect(text).not.toContain("example.invalid")
  })

  test("no secret material appears even when the principal is denied everything", async () => {
    const { text } = await call({ subject: DISABLED_USER_ID })
    expect(text).not.toContain(SECRET_VALUE)
    expect(text).not.toContain(SECRET_CIPHERTEXT)
  })

  test("the response carries no deciding-grant identifiers", async () => {
    const { text } = await call()
    expect(text).not.toContain("decidedByGrantId")
    expect(text).not.toContain("sg-a")
  })
})

describe("GET .../mcp-access — the route holds no policy of its own", () => {
  const routeSource = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "+server.ts"), "utf8")

  test("it calls resolveMcpAccess and reimplements none of it", () => {
    expect(routeSource).toContain("resolveMcpAccess")
    for (const term of [
      "explicit_deny",
      "server_denied",
      "server_not_approved",
      "tool_blocked",
      "definition_drift",
      "not_in_pin",
      "persona_narrowed",
      "no_grant",
      "mcpToolTable",
    ]) {
      expect(routeSource).not.toContain(term)
    }
  })

  test("it reads no grant table, so the single-resolver guard stays green", () => {
    expect(routeSource).not.toMatch(/GrantTable/)
  })
})

const GATEWAY_MCP_SOURCE = join(
  (import.meta as ImportMeta & { dir: string }).dir,
  "../".repeat(6),
  "../gateway/crates/core/src/mcp.rs",
)

interface RustField {
  readonly rust: string
  readonly wire: string
}

function snakeToCamel(value: string): string {
  return value.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase())
}

function rustStructFields(source: string, structName: string): RustField[] {
  const marker = `pub struct ${structName} {`
  const start = source.indexOf(marker)
  if (start === -1) throw new Error(`gateway struct ${structName} not found in ${GATEWAY_MCP_SOURCE}`)
  const attributesStart = source.lastIndexOf("\n\n", start)
  const attributes = source.slice(attributesStart === -1 ? 0 : attributesStart, start)
  const renameAll = attributes.includes('rename_all = "camelCase"')
  const end = source.indexOf("\n}", start)
  const body = source.slice(start + marker.length, end)

  const fields: RustField[] = []
  let pendingRename: string | undefined
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim()
    if (line.startsWith("#[serde(")) {
      const rename = /rename\s*=\s*"([^"]+)"/.exec(line)
      pendingRename = rename?.[1]
      continue
    }
    const field = /^pub\s+(\w+)\s*:/.exec(line)
    if (!field) continue
    const rust = field[1] as string
    fields.push({ rust, wire: pendingRename ?? (renameAll ? snakeToCamel(rust) : rust) })
    pendingRename = undefined
  }
  if (fields.length === 0) throw new Error(`gateway struct ${structName} parsed to no fields`)
  return fields
}

describe("contract: the gateway's ResolvedMcpAccess deserialises this response field for field", () => {
  const rustSource = readFileSync(GATEWAY_MCP_SOURCE, "utf8")

  test("every field the gateway reads on the decision is present and named identically", async () => {
    const { payload } = (await call()) as { payload: WirePayload }
    for (const field of rustStructFields(rustSource, "ResolvedMcpAccess")) {
      expect(Object.keys(payload.data)).toContain(field.wire)
    }
  })

  test("every field the gateway reads on an allowed tool is present and named identically", async () => {
    const { payload } = (await call()) as { payload: WirePayload }
    const entry = payload.data.allowedTools[0]
    expect(entry).toBeDefined()
    for (const field of rustStructFields(rustSource, "ResolvedMcpAccessTool")) {
      expect(Object.keys(entry as object)).toContain(field.wire)
    }
  })

  test("every field the gateway reads on an allowed server is present and named identically", async () => {
    const { payload } = (await call()) as { payload: WirePayload }
    const entry = payload.data.servers[0]
    expect(entry).toBeDefined()
    for (const field of rustStructFields(rustSource, "ResolvedMcpAccessServer")) {
      expect(Object.keys(entry as object)).toContain(field.wire)
    }
  })

  test("the gateway's allow-set lookup key is the wireName this route emits", () => {
    expect(rustSource).toContain("tool.wire_name == policy_name")
    expect(rustSource).toContain('format!("{slug}{MCP_WIRE_NAME_SEPARATOR}{tool_name}").to_ascii_lowercase()')
    expect(rustSource).toContain('pub const MCP_WIRE_NAME_SEPARATOR: &str = "__";')
  })

  test("the gateway only accepts an active principal, so principalStatus must be spelled this way", async () => {
    expect(rustSource).toContain('self.principal_status == "active"')
    const { payload } = (await call()) as { payload: WirePayload }
    expect(payload.data.principalStatus).toBe("active")
  })

  test("the pending-authorisation reason is a closed code the gateway's McpUnavailableReason parses", async () => {
    const reasons = readFileSync(GATEWAY_MCP_SOURCE, "utf8")
    withUndiscoveredServer()
    setRows("mcp_server_grant", [
      grant("sg-pending", { mcpServerId: PENDING_SERVER, principalType: "user", principalUserId: USER_ID }),
    ])
    const { payload } = (await call()) as { payload: WirePayload }
    const emitted = payload.data.servers.find((row) => row.slug === "confluence")?.unavailableReason
    expect(emitted).toBeTruthy()
    expect(reasons).toContain(`"${emitted}"`)
    expect(reasons).toContain("pub enum McpUnavailableReason")
    expect(reasons).toContain("pub unavailable_reason: Option<McpUnavailableReason>,")
  })

  test("the gateway enumerates inventory servers from this list, so an empty allow-set no longer hides one", () => {
    const core = readFileSync(GATEWAY_MCP_SOURCE, "utf8")
    const names = /pub fn server_names\(&self\) -> Vec<String> \{([\s\S]*?)\n    \}/.exec(core)?.[1] ?? ""
    expect(names).toContain("for server in &self.servers")
    expect(names).not.toContain("allowed_tools")

    const routes = readFileSync(
      join((import.meta as ImportMeta & { dir: string }).dir, "../".repeat(6), "../gateway/src/routes/mcp.rs"),
      "utf8",
    )
    expect(routes).toContain("let granted = access.server_names();")
    expect(routes).toContain("let server_names = inventory_server_names(&access, requested.as_deref());")
    expect(routes).toContain("servers_pending_authorization")
  })

  test("the envelope is { data }, as AdminClient::fetch_mcp_access expects", async () => {
    const { payload } = (await call()) as { payload: WirePayload }
    expect(Object.keys(payload)).toEqual(["data"])
  })
})
