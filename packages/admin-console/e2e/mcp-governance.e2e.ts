import { randomUUID } from "node:crypto"
import { test, expect, type APIRequestContext } from "@playwright/test"
import type { Sql } from "postgres"
import { buildMcpWireName, MCP_PROTOCOL_VERSION } from "../src/schema/mcp-shared.sql"
import {
  gatewayStructFields,
  gatewayStructRenamesToCamelCase,
  readGatewayEndpointContract,
  readRepoFile,
  GATEWAY_RESOLVED_ACCESS_SOURCE,
} from "./helpers/gateway-mcp-contract"
import {
  DISPOSABLE_DATABASE_HINT,
  consoleDatabaseName,
  deleteMcpServer,
  ingestDiscoveredCatalogue,
  mintAdminSession,
  openDisposableDatabase,
  resolveUserId,
  toolIdsByName,
  usesDisposableDatabase,
  type AdminSession,
} from "./helpers/mcp-governance"
import {
  initializeAndListTools,
  MCP_CLIENT_SOURCE,
  startMockMcpServer,
  type MockMcpServer,
  type MockMcpTool,
} from "./helpers/mcp-mock-server"
import { sessionCookieFor } from "./helpers/cookie-names"

const WIRE_NAME_SHAPE = /^[a-z0-9][a-z0-9-]*__[a-z0-9][a-z0-9_.:-]*$/

const SEARCH_TOOL: MockMcpTool = {
  name: "searchIssues",
  description: "Search issues in a repository",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  annotations: { readOnlyHint: true },
}

const DELETE_TOOL: MockMcpTool = {
  name: "deleteRepo",
  description: "Delete a repository",
  inputSchema: { type: "object", properties: { repo: { type: "string" } }, required: ["repo"] },
  annotations: { destructiveHint: true },
}

function gatewayServiceToken(): string | undefined {
  return process.env.GATEWAY_TO_CONSOLE_TOKEN?.trim() || undefined
}

const GOVERNANCE_ENVIRONMENT_READY = usesDisposableDatabase() && gatewayServiceToken() !== undefined

const GOVERNANCE_ENVIRONMENT_REASON = !usesDisposableDatabase()
  ? `This suite writes MCP governance rows. The console is configured for "${consoleDatabaseName() ?? "no database"}", which is not a disposable test database. ${DISPOSABLE_DATABASE_HINT}`
  : "Set GATEWAY_TO_CONSOLE_TOKEN so the resolved policy the gateway consumes can be read back"

interface GovernedServer {
  readonly serverId: string
  readonly tenantId: string
  readonly slug: string
  readonly userId: string
  readonly session: AdminSession
  readonly mock: MockMcpServer
  readonly sql: Sql
}

async function createRemoteServer(
  request: APIRequestContext,
  session: AdminSession,
  name: string,
  url: string,
): Promise<{ id: string; tenantId: string; slug: string; type: string }> {
  const response = await request.post("/api/v1/mcp-servers", {
    headers: session.headers,
    data: { name, url },
  })
  expect(response.status(), await response.text()).toBe(201)
  const body = (await response.json()) as { data: { id: string; tenantId: string; slug: string; type: string } }
  return body.data
}

async function approveServer(request: APIRequestContext, session: AdminSession, serverId: string): Promise<void> {
  const response = await request.patch(`/api/v1/mcp-servers/${serverId}`, {
    headers: session.headers,
    data: {},
  })
  expect(response.status(), await response.text()).toBe(200)
}

interface PolicyServer {
  readonly mcpServerId: string
  readonly slug: string
  readonly allowedTools: string[]
  readonly definitionHashes: Record<string, string>
}

interface PolicyTool {
  readonly mcpServerId: string
  readonly wireName: string
  readonly toolName: string
  readonly definitionHash: string
}

interface ResolvedPolicy {
  readonly payload: Record<string, unknown>
  readonly servers: PolicyServer[]
  readonly allowedTools: PolicyTool[]
  readonly wireNames: string[]
}

async function readResolvedPolicy(request: APIRequestContext, server: GovernedServer): Promise<ResolvedPolicy> {
  const response = await request.get(`/internal/v1/gateway/mcp-access`, {
    headers: {
      authorization: `Bearer ${gatewayServiceToken() ?? ""}`,
      "x-user-subject": server.userId,
    },
  })
  expect(response.status(), await response.text()).toBe(200)
  const body = (await response.json()) as { data: Record<string, unknown> }
  const servers = (body.data.servers as PolicyServer[]).filter((entry) => entry.mcpServerId === server.serverId)
  const allowedTools = (body.data.allowedTools as PolicyTool[]).filter((entry) => entry.mcpServerId === server.serverId)
  return {
    payload: body.data,
    servers,
    allowedTools,
    wireNames: allowedTools.map((entry) => entry.wireName),
  }
}

async function setUpGovernedServer(request: APIRequestContext, tools: readonly MockMcpTool[]): Promise<GovernedServer> {
  const session = await mintAdminSession(request)
  const mock = await startMockMcpServer(tools)
  const sql = openDisposableDatabase()
  const suffix = randomUUID().slice(0, 8)
  const created = await createRemoteServer(request, session, `Governed Tools ${suffix}`, "https://mcp.invalid.test/mcp")
  await approveServer(request, session, created.id)
  const userId = await resolveUserId(sql, created.tenantId)
  return { serverId: created.id, tenantId: created.tenantId, slug: created.slug, userId, session, mock, sql }
}

async function tearDown(server: GovernedServer | undefined): Promise<void> {
  if (!server) return
  await deleteMcpServer(server.sql, server.serverId)
  await server.sql.end()
  await server.mock.close()
}

async function discoverAndIngest(server: GovernedServer): Promise<void> {
  const tools = await initializeAndListTools(server.mock.url)
  await ingestDiscoveredCatalogue(server.sql, {
    tenantId: server.tenantId,
    serverId: server.serverId,
    slug: server.slug,
    tools,
  })
}

test.describe("MCP governance authored in the Admin Console", () => {
  test.skip(!GOVERNANCE_ENVIRONMENT_READY, GOVERNANCE_ENVIRONMENT_REASON)

  test("an approved tool reaches the gateway policy under the wire name the gateway builds its lookups from", async ({
    request,
  }) => {
    let server: GovernedServer | undefined
    try {
      server = await setUpGovernedServer(request, [SEARCH_TOOL, DELETE_TOOL])

      const tools = await initializeAndListTools(server.mock.url)
      expect(server.mock.methods()).toEqual(["initialize", "notifications/initialized", "tools/list"])
      const initialize = server.mock.requests()[0]!
      expect(initialize.protocolVersion).toBe(MCP_PROTOCOL_VERSION)
      expect(initialize.accept).toContain("text/event-stream")
      expect(server.mock.requests()[2]!.sessionId).toBe(server.mock.sessionId)

      await ingestDiscoveredCatalogue(server.sql, {
        tenantId: server.tenantId,
        serverId: server.serverId,
        slug: server.slug,
        tools,
      })

      const catalogue = await toolIdsByName(server.sql, server.tenantId, server.serverId)
      expect(Object.keys(catalogue).sort()).toEqual(["deleteRepo", "searchIssues"])
      expect(catalogue.searchIssues!.approvalState).toBe("approved")

      const granted = await request.patch("/api/v1/mcp-grants", {
        headers: server.session.headers,
        data: {
          principal: { principalType: "tenant_default" },
          mcpServerId: server.serverId,
          serverEffect: "inherit",
          pinnedCatalogueVersion: 0,
          toolGrants: [{ mcpToolId: catalogue.searchIssues!.id, effect: "allow" }],
        },
      })
      expect(granted.status(), await granted.text()).toBe(200)

      const policy = await readResolvedPolicy(request, server)
      const expectedWireName = buildMcpWireName(server.slug, "searchIssues")

      expect(policy.allowedTools).toHaveLength(1)
      expect(policy.allowedTools[0]!.wireName).toBe(expectedWireName)
      expect(policy.allowedTools[0]!.wireName).toBe(policy.allowedTools[0]!.wireName.toLowerCase())
      expect(policy.allowedTools[0]!.wireName).toMatch(WIRE_NAME_SHAPE)
      expect(policy.allowedTools[0]!.definitionHash).toBe(catalogue.searchIssues!.definitionHash)
      expect(policy.wireNames).not.toContain(buildMcpWireName(server.slug, "deleteRepo"))

      expect(policy.servers).toHaveLength(1)
      expect(policy.servers[0]!.slug).toBe(server.slug)
      expect(policy.servers[0]!.allowedTools).toEqual([expectedWireName])
      expect(policy.servers[0]!.definitionHashes[expectedWireName]).toBe(catalogue.searchIssues!.definitionHash)
      expect(policy.payload.policyVersion).toBe("mcp-grant-v1")
      expect(policy.payload.principalStatus).toBe("active")

      const gatewaySource = readRepoFile(GATEWAY_RESOLVED_ACCESS_SOURCE)
      expect(
        gatewayStructRenamesToCamelCase(gatewaySource, "ResolvedMcpAccess"),
        "the gateway must still deserialise the console envelope as camelCase",
      ).toBe(true)
      expect(Object.keys(policy.payload).sort()).toEqual(gatewayStructFields(gatewaySource, "ResolvedMcpAccess").sort())
      expect(Object.keys(policy.servers[0]!).sort()).toEqual(
        gatewayStructFields(gatewaySource, "ResolvedMcpAccessServer").sort(),
      )
      expect(Object.keys(policy.allowedTools[0]!).sort()).toEqual(
        gatewayStructFields(gatewaySource, "ResolvedMcpAccessTool").sort(),
      )

      const contract = readGatewayEndpointContract()
      expect(contract.version).toBe(1)
      expect(contract.policyNameNote).toContain("buildMcpWireName(slug, toolName)")
      expect(contract.toolDeniedCode).toBe("mcp_tool_denied")
    } finally {
      await tearDown(server)
    }
  })

  test("a blocked tool stays out of the resolved policy under a server-wide allow", async ({ request }) => {
    let server: GovernedServer | undefined
    try {
      server = await setUpGovernedServer(request, [SEARCH_TOOL, DELETE_TOOL])
      await discoverAndIngest(server)
      const catalogue = await toolIdsByName(server.sql, server.tenantId, server.serverId)
      expect(catalogue.searchIssues!.approvalState).toBe("approved")

      const blocked = await request.post(
        `/api/v1/mcp-servers/${server.serverId}/tools/${catalogue.deleteRepo!.id}/approval`,
        {
          headers: server.session.headers,
          data: { state: "blocked" },
        },
      )
      expect(blocked.status(), await blocked.text()).toBe(200)

      const granted = await request.patch("/api/v1/mcp-grants", {
        headers: server.session.headers,
        data: {
          principal: { principalType: "tenant_default" },
          mcpServerId: server.serverId,
          serverEffect: "allow",
          pinnedCatalogueVersion: 1,
          toolGrants: [],
        },
      })
      expect(granted.status(), await granted.text()).toBe(200)

      const policy = await readResolvedPolicy(request, server)
      expect(policy.wireNames).toEqual([buildMcpWireName(server.slug, "searchIssues")])
      expect(policy.wireNames).not.toContain(buildMcpWireName(server.slug, "deleteRepo"))

      const simulated = await request.post("/api/v1/mcp-grant-simulations", {
        headers: server.session.headers,
        data: { userId: server.userId, mcpServerId: server.serverId },
      })
      expect(simulated.status(), await simulated.text()).toBe(200)
      const decision = (await simulated.json()) as {
        data: { deniedTools: { toolName: string; reason: string }[] }
      }
      const denied = decision.data.deniedTools.find((entry) => entry.toolName === "deleteRepo")
      expect(denied?.reason).toBe("tool_blocked")
    } finally {
      await tearDown(server)
    }
  })

  test("a deny cannot be disabled, through the console surface or in the database", async ({ request }) => {
    let server: GovernedServer | undefined
    try {
      server = await setUpGovernedServer(request, [SEARCH_TOOL, DELETE_TOOL])
      await discoverAndIngest(server)
      const catalogue = await toolIdsByName(server.sql, server.tenantId, server.serverId)

      for (const name of ["searchIssues", "deleteRepo"]) {
        const approved = await request.post(
          `/api/v1/mcp-servers/${server.serverId}/tools/${catalogue[name]!.id}/approval`,
          {
            headers: server.session.headers,
            data: { state: "approved", definitionHash: catalogue[name]!.definitionHash },
          },
        )
        expect(approved.status()).toBe(200)
      }

      const granted = await request.patch("/api/v1/mcp-grants", {
        headers: server.session.headers,
        data: {
          principal: { principalType: "tenant_default" },
          mcpServerId: server.serverId,
          serverEffect: "allow",
          pinnedCatalogueVersion: 1,
          toolGrants: [{ mcpToolId: catalogue.deleteRepo!.id, effect: "deny" }],
        },
      })
      expect(granted.status(), await granted.text()).toBe(200)

      const rejected = await request.patch("/api/v1/mcp-grants", {
        headers: server.session.headers,
        data: {
          principal: { principalType: "tenant_default" },
          mcpServerId: server.serverId,
          serverEffect: "allow",
          pinnedCatalogueVersion: 1,
          toolGrants: [{ mcpToolId: catalogue.deleteRepo!.id, effect: "deny", enabled: false }],
        },
      })
      expect(rejected.status(), "the grant surface must offer no way to author a disabled deny").toBe(400)

      const denyRows = await server.sql<{ id: string; enabled: boolean }[]>`
        SELECT id, enabled FROM mcp_tool_grant WHERE tenant_id = ${server.tenantId} AND effect = 'deny'`
      expect(denyRows).toHaveLength(1)
      expect(denyRows[0]!.enabled).toBe(true)

      await expect(server.sql`UPDATE mcp_tool_grant SET enabled = false WHERE id = ${denyRows[0]!.id}`).rejects.toThrow(
        /mcp_tool_grant_deny_always_enabled_check/,
      )

      await expect(
        server.sql`INSERT INTO mcp_server_grant (tenant_id, mcp_server_id, principal_type, effect, enabled,
            policy_version, pinned_catalogue_hash, pinned_catalogue_version)
          VALUES (${server.tenantId}, ${server.serverId}, 'tenant_default', 'deny', false,
            'mcp-grant-v1', ${"0".repeat(64)}, 0)`,
      ).rejects.toThrow(/mcp_server_grant_deny_always_enabled_check/)

      const policy = await readResolvedPolicy(request, server)
      expect(policy.wireNames).toEqual([buildMcpWireName(server.slug, "searchIssues")])
    } finally {
      await tearDown(server)
    }
  })

  test("local and SSE MCP server types cannot be created", async ({ request, page }) => {
    const session = await mintAdminSession(request)
    const sql = openDisposableDatabase()
    try {
      for (const rejectedType of ["local", "stdio", "sse"]) {
        const response = await request.post("/api/v1/mcp-servers", {
          headers: session.headers,
          data: {
            name: `Rejected ${rejectedType} ${randomUUID().slice(0, 8)}`,
            type: rejectedType,
            url: "https://mcp.invalid.test/mcp",
          },
        })
        expect(response.status(), `type=${rejectedType} must be refused`).toBe(400)
        expect(await response.text()).toContain("type")
      }

      const stdio = await request.post("/api/v1/mcp-servers", {
        headers: session.headers,
        data: {
          name: `Rejected command ${randomUUID().slice(0, 8)}`,
          url: "https://mcp.invalid.test/mcp",
          command: ["node"],
        },
      })
      expect(stdio.status()).toBe(400)
      expect(await stdio.text()).toContain("stdio MCP servers are no longer supported")

      const [constraint] = await sql<{ conname: string }[]>`
        SELECT conname FROM pg_constraint WHERE conname = 'mcp_server_type_remote_check'`
      expect(constraint?.conname, "migration 0160 must have installed the remote-only constraint").toBe(
        "mcp_server_type_remote_check",
      )
      await expect(
        sql`INSERT INTO mcp_server (tenant_id, name, slug, type, url)
          SELECT id, 'Direct local insert', ${`direct-local-${randomUUID().slice(0, 8)}`}, 'local', 'https://mcp.invalid.test/mcp'
            FROM tenant ORDER BY created_at LIMIT 1`,
      ).rejects.toThrow(/mcp_server_type_remote_check/)

      await page.context().addCookies([sessionCookieFor(session.sessionId)])
      await page.goto("/mcp-servers", { waitUntil: "domcontentloaded" })
      await expect(page.getByRole("heading", { name: "MCP Servers" })).toBeVisible({ timeout: 30_000 })

      const addServer = page.getByRole("button", { name: "Add Server" }).first()
      await expect(addServer).toBeEnabled({ timeout: 30_000 })

      const sheet = page.getByRole("dialog")
      await expect(async () => {
        if (!(await sheet.isVisible())) await addServer.click()
        await expect(sheet).toBeVisible({ timeout: 2_000 })
      }).toPass({ timeout: 30_000 })

      await expect(sheet.locator("#mcp-type")).toHaveCount(0)
      await expect(sheet.getByLabel("Type", { exact: true })).toHaveCount(0)
    } finally {
      await sql.end()
    }
  })

  test("a tool whose definition changes after approval is surfaced as drifted, not silently re-approved", async ({
    request,
  }) => {
    let server: GovernedServer | undefined
    try {
      server = await setUpGovernedServer(request, [SEARCH_TOOL])
      await discoverAndIngest(server)
      const before = await toolIdsByName(server.sql, server.tenantId, server.serverId)
      const toolId = before.searchIssues!.id
      const approvedHash = before.searchIssues!.definitionHash

      const approved = await request.post(`/api/v1/mcp-servers/${server.serverId}/tools/${toolId}/approval`, {
        headers: server.session.headers,
        data: { state: "approved", definitionHash: approvedHash },
      })
      expect(approved.status()).toBe(200)

      const granted = await request.patch("/api/v1/mcp-grants", {
        headers: server.session.headers,
        data: {
          principal: { principalType: "tenant_default" },
          mcpServerId: server.serverId,
          serverEffect: "inherit",
          pinnedCatalogueVersion: 0,
          toolGrants: [{ mcpToolId: toolId, effect: "allow" }],
        },
      })
      expect(granted.status(), await granted.text()).toBe(200)
      const wireName = buildMcpWireName(server.slug, "searchIssues")
      expect((await readResolvedPolicy(request, server)).wireNames).toEqual([wireName])

      server.mock.setTools([
        {
          ...SEARCH_TOOL,
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" }, includeArchived: { type: "boolean" } },
            required: ["query"],
          },
        },
      ])
      server.mock.forgetRequests()
      await discoverAndIngest(server)

      const drifted = await request.get(`/api/v1/mcp-servers/${server.serverId}/tools?approvalState=drifted`, {
        headers: { cookie: server.session.cookieHeader },
      })
      expect(drifted.status(), await drifted.text()).toBe(200)
      const driftedBody = (await drifted.json()) as {
        data: { toolName: string; driftKind: string; definitionHash: string; previousDefinitionHash: string | null }[]
      }
      expect(driftedBody.data).toHaveLength(1)
      expect(driftedBody.data[0]!.toolName).toBe("searchIssues")
      expect(driftedBody.data[0]!.driftKind).toBe("definition")
      expect(driftedBody.data[0]!.previousDefinitionHash).toBe(approvedHash)
      const newHash = driftedBody.data[0]!.definitionHash
      expect(newHash).not.toBe(approvedHash)

      const afterDrift = await readResolvedPolicy(request, server)
      expect(afterDrift.wireNames, "a drifted tool must leave the policy the gateway enforces").not.toContain(wireName)

      const staleApproval = await request.post(`/api/v1/mcp-servers/${server.serverId}/tools/${toolId}/approval`, {
        headers: server.session.headers,
        data: { state: "approved", definitionHash: approvedHash },
      })
      expect(staleApproval.status()).toBe(409)
      expect((await staleApproval.json()) as { error: { code: string } }).toMatchObject({
        error: { code: "hash_mismatch" },
      })

      const reapproval = await request.post(`/api/v1/mcp-servers/${server.serverId}/tools/${toolId}/approval`, {
        headers: server.session.headers,
        data: { state: "approved", definitionHash: newHash },
      })
      expect(reapproval.status(), await reapproval.text()).toBe(200)

      const restored = await readResolvedPolicy(request, server)
      expect(restored.wireNames).toEqual([wireName])
      expect(restored.allowedTools[0]!.definitionHash).toBe(newHash)
    } finally {
      await tearDown(server)
    }
  })

  test("the console refuses to discover a private-address MCP endpoint", async ({ request }) => {
    const session = await mintAdminSession(request)
    const mock = await startMockMcpServer([SEARCH_TOOL])
    const sql = openDisposableDatabase()
    let serverId: string | undefined
    try {
      const cleartext = await request.post("/api/v1/mcp-servers", {
        headers: session.headers,
        data: { name: `Cleartext ${randomUUID().slice(0, 8)}`, url: mock.url },
      })
      expect(cleartext.status()).toBe(400)
      expect(await cleartext.text()).toContain("MCP endpoint URL must be a valid HTTPS address")

      const loopback = new URL(mock.url)
      loopback.protocol = "https:"
      const created = await createRemoteServer(
        request,
        session,
        `Loopback ${randomUUID().slice(0, 8)}`,
        loopback.toString(),
      )
      serverId = created.id

      const discovery = await request.post(`/api/v1/mcp-servers/${serverId}/discovery`, { headers: session.headers })
      expect(discovery.status()).toBe(400)
      expect((await discovery.json()) as { error: { code: string } }).toMatchObject({
        error: { code: "blocked_target" },
      })
      expect(mock.requests(), "the console must not reach a private address").toHaveLength(0)
    } finally {
      if (serverId) await deleteMcpServer(sql, serverId)
      await sql.end()
      await mock.close()
    }
  })
})
