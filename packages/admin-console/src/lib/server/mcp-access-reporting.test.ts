import { beforeEach, describe, expect, test } from "bun:test"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  HOME_TENANT,
  KEY_ID,
  OTHER_USER_ID,
  PERSONA_ID,
  SERVER_A,
  SERVER_B,
  TOOL_A1,
  TOOL_A2,
  TOOL_B1,
  USER_ID,
  homeSubject,
  resolveMcpAccess,
  server,
  serverGrant,
  setRows,
  tool,
  toolGrant,
  user,
  resetFixtures,
} from "./mcp-access.test-support"

beforeEach(resetFixtures)

describe("resolveMcpAccess — a granted server with no discovered tool is reported, not dropped", () => {
  beforeEach(() => {
    setRows("mcp_tool", [])
  })

  test("a per-user-OAuth server the principal is granted reaches the gateway asking for authorisation", async () => {
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    const entry = decision.servers.find((row) => row.mcpServerId === SERVER_A)
    expect(entry).toBeDefined()
    expect(entry?.allowedTools).toEqual([])
    expect(entry?.unavailableReason).toBe("user_authorization_required")
    expect(entry?.credentialMode).toBe("per_user_oauth")
  })

  test("every per-principal credential mode asks for authorisation rather than looking misconfigured", async () => {
    for (const mode of ["per_user_oauth", "ema", "identity_forward"]) {
      setRows("mcp_server", [server(SERVER_A, { credentialMode: mode })])
      setRows("mcp_server_grant", [
        serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      ])
      const decision = await resolveMcpAccess(homeSubject)
      expect(decision.servers[0]?.unavailableReason).toBe("user_authorization_required")
    }
  })

  test("a server that needs no per-user sign-in is reported as needing an administrator instead", async () => {
    setRows("mcp_server", [
      server(SERVER_A, { credentialMode: "none" }),
      server(SERVER_B, { credentialMode: "tenant_shared" }),
    ])
    setRows("mcp_server_grant", [
      serverGrant("s-a", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      serverGrant("s-b", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_B }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers.map((row) => row.unavailableReason)).toEqual([
      "server_misconfigured",
      "server_misconfigured",
    ])
  })

  test("the reported server carries a coarse reason and no connection material at all", async () => {
    setRows("mcp_server", [
      server(SERVER_A, {
        credentialMode: "per_user_oauth",
        url: "https://github.example.invalid/mcp",
        secretsEnc: "v1:enc:sk-live-do-not-leak",
        headersEnc: "v1:enc:Bearer sk-live-do-not-leak",
      }),
    ])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    const entry = decision.servers[0]
    expect(Object.keys(entry ?? {}).sort()).toEqual(
      [
        "allowedTools",
        "credentialMode",
        "definitionHashes",
        "mcpServerId",
        "name",
        "severities",
        "slug",
        "unavailableReason",
      ].sort(),
    )
    expect(JSON.stringify(decision)).not.toContain("sk-live-do-not-leak")
    expect(JSON.stringify(decision)).not.toContain("github.example.invalid")
    expect(JSON.stringify(decision)).not.toContain("s-allow")
  })

  test("a server the principal holds no grant for stays invisible, so nobody can enumerate the estate", async () => {
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" }), server(SERVER_B)])
    setRows("mcp_server_grant", [])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers).toEqual([])
  })

  test("another principal's grant does not surface the server to this one", async () => {
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-other", { principalType: "user", principalUserId: OTHER_USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers).toEqual([])
  })

  test("a deny keeps the server invisible even where an allow also reaches the principal", async () => {
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      serverGrant("s-deny", { principalType: "tenant_default", mcpServerId: SERVER_A, effect: "deny" }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers).toEqual([])
  })

  test("a disabled allow grant does not surface the server", async () => {
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", {
        principalType: "user",
        principalUserId: USER_ID,
        mcpServerId: SERVER_A,
        enabled: false,
      }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers).toEqual([])
  })

  test("a server an administrator has not approved or has switched off stays invisible", async () => {
    for (const overrides of [
      { approvalState: "draft" },
      { approvalState: "suspended" },
      { approvalState: "archived" },
      { enabled: false },
    ]) {
      setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth", ...overrides })])
      setRows("mcp_server_grant", [
        serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      ])
      const decision = await resolveMcpAccess(homeSubject)
      expect(decision.servers).toEqual([])
    }
  })

  test("a persona deny keeps a granted zero-tool server invisible", async () => {
    setRows("agent_persona", [{ id: PERSONA_ID, tenantId: HOME_TENANT, enabled: true }])
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      serverGrant("s-persona-deny", {
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        mcpServerId: SERVER_A,
        effect: "deny",
      }),
    ])
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(decision.servers).toEqual([])
  })

  test("a persona that is not granted the server cannot see it either, so the lens only narrows", async () => {
    setRows("agent_persona", [{ id: PERSONA_ID, tenantId: HOME_TENANT, enabled: true }])
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(decision.servers).toEqual([])
  })

  test("a persona granted the same server sees it, carrying the same reason", async () => {
    setRows("agent_persona", [{ id: PERSONA_ID, tenantId: HOME_TENANT, enabled: true }])
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      serverGrant("s-persona", {
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        mcpServerId: SERVER_A,
      }),
    ])
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(decision.servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
    expect(decision.servers[0]?.unavailableReason).toBe("user_authorization_required")
  })

  test("a disabled principal is still told nothing, so the report never widens a denied principal", async () => {
    setRows("user", [user({ enabled: false })])
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.principalStatus).toBe("disabled")
    expect(decision.servers).toEqual([])
  })

  test("an integration access key sees a zero-tool server only through its own grant", async () => {
    setRows("integration_access_key", [{ id: KEY_ID, tenantId: HOME_TENANT, revoked: false, expiresAt: null }])
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_server_grant", [
      serverGrant("s-key", {
        principalType: "integration_access_key",
        principalIntegrationAccessKeyId: KEY_ID,
        mcpServerId: SERVER_A,
      }),
    ])
    const keySubject = {
      tenantId: HOME_TENANT,
      kind: "integration_access_key",
      integrationAccessKeyId: KEY_ID,
    } as const
    expect((await resolveMcpAccess(keySubject)).servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
    expect((await resolveMcpAccess(homeSubject)).servers).toEqual([])
  })
})

describe("resolveMcpAccess — a granted server narrowed to nothing says so instead of vanishing", () => {
  test("a server whose tools exist but are all denied is reported as excluded by governance", async () => {
    setRows("mcp_server", [server(SERVER_A)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue"), tool(TOOL_A2, SERVER_A, "delete_repo")])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    setRows("mcp_tool_grant", [
      toolGrant("t-deny-1", { principalType: "user", principalUserId: USER_ID, mcpToolId: TOOL_A1, effect: "deny" }),
      toolGrant("t-deny-2", { principalType: "user", principalUserId: USER_ID, mcpToolId: TOOL_A2, effect: "deny" }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
    expect(decision.servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
    expect(decision.servers[0]?.allowedTools).toEqual([])
    expect(decision.servers[0]?.unavailableReason).toBe("excluded_by_governance")
  })

  test("a freshly discovered server whose tools are all still pending approval does not vanish again", async () => {
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_tool", [
      tool(TOOL_A1, SERVER_A, "create_issue", { approvalState: "pending", approvedDefinitionHash: null }),
    ])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.deniedTools[0]?.reason).toBe("tool_blocked")
    expect(decision.servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
    expect(decision.servers[0]?.unavailableReason).toBe("excluded_by_governance")
  })

  test("narrowing to nothing still never reveals a server the principal holds no grant for", async () => {
    setRows("mcp_server", [server(SERVER_A), server(SERVER_B)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue"), tool(TOOL_B1, SERVER_B, "search")])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    setRows("mcp_tool_grant", [
      toolGrant("t-deny", { principalType: "user", principalUserId: USER_ID, mcpToolId: TOOL_A1, effect: "deny" }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
  })

  test("a tool-level allow on a blocked tool still reveals why its server is unusable", async () => {
    setRows("mcp_server", [server(SERVER_A), server(SERVER_B)])
    setRows("mcp_tool", [
      tool(TOOL_A1, SERVER_A, "create_issue", { approvalState: "pending", approvedDefinitionHash: null }),
      tool(TOOL_B1, SERVER_B, "search"),
    ])
    setRows("mcp_server_grant", [])
    setRows("mcp_tool_grant", [
      toolGrant("t-allow", { principalType: "user", principalUserId: USER_ID, mcpToolId: TOOL_A1 }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.allowedTools).toEqual([])
    expect(decision.servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
    expect(decision.servers[0]?.unavailableReason).toBe("excluded_by_governance")
  })

  test("a tool-level deny on the only granted tool keeps its server invisible", async () => {
    setRows("mcp_server", [server(SERVER_A)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue")])
    setRows("mcp_server_grant", [])
    setRows("mcp_tool_grant", [
      toolGrant("t-deny", { principalType: "user", principalUserId: USER_ID, mcpToolId: TOOL_A1, effect: "deny" }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers).toEqual([])
  })

  test("another principal's tool grant does not reveal the server either", async () => {
    setRows("mcp_server", [server(SERVER_A)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue", { approvalState: "pending" })])
    setRows("mcp_server_grant", [])
    setRows("mcp_tool_grant", [
      toolGrant("t-other", { principalType: "user", principalUserId: OTHER_USER_ID, mcpToolId: TOOL_A1 }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers).toEqual([])
  })

  test("a persona narrowed to nothing sees the server only where the persona itself is granted it", async () => {
    setRows("agent_persona", [{ id: PERSONA_ID, tenantId: HOME_TENANT, enabled: true }])
    setRows("mcp_server", [server(SERVER_A), server(SERVER_B)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue"), tool(TOOL_B1, SERVER_B, "search")])
    setRows("mcp_server_grant", [
      serverGrant("s-user-a", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
      serverGrant("s-user-b", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_B }),
      serverGrant("s-persona-a", {
        principalType: "agent_persona",
        principalAgentPersonaId: PERSONA_ID,
        mcpServerId: SERVER_A,
      }),
    ])
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA_ID })
    expect(decision.servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
    expect(decision.servers[0]?.unavailableReason).toBeNull()
  })

  test("a server whose only live tool was removed is treated as nothing discovered", async () => {
    setRows("mcp_server", [server(SERVER_A, { credentialMode: "per_user_oauth" })])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue", { removedAt: new Date("2026-01-01T00:00:00.000Z") })])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers.map((row) => row.mcpServerId)).toEqual([SERVER_A])
    expect(decision.servers[0]?.unavailableReason).toBe("user_authorization_required")
  })

  test("an allowed server carries no reason, so the gateway never mistakes a working server for a broken one", async () => {
    setRows("mcp_server", [server(SERVER_A)])
    setRows("mcp_tool", [tool(TOOL_A1, SERVER_A, "create_issue")])
    setRows("mcp_server_grant", [
      serverGrant("s-allow", { principalType: "user", principalUserId: USER_ID, mcpServerId: SERVER_A }),
    ])
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers[0]?.allowedTools).toEqual(["srv__create_issue"])
    expect(decision.servers[0]?.unavailableReason).toBeNull()
  })
})

const moduleSource = readFileSync(new URL("./mcp-access.ts", import.meta.url), "utf8")

describe("resolveMcpAccess — a second implementation is not possible", () => {
  test("the module exports exactly one runtime value", () => {
    const runtimeExports = moduleSource.match(/^export (?:async )?(?:function|const|class|let|var) /gm) ?? []
    expect(runtimeExports).toHaveLength(1)
    expect(moduleSource).toContain("export async function resolveMcpAccess")
    expect(moduleSource).not.toMatch(/^export \{/m)
    expect(moduleSource).not.toMatch(/^export \*/m)
    expect(moduleSource).not.toMatch(/^export default/m)
  })

  test("every query the resolver issues is scoped to the caller's tenant", () => {
    const segments = moduleSource.split("db()").slice(1)
    expect(segments.length).toBeGreaterThan(0)
    for (const segment of segments) {
      const head = segment.slice(0, segment.indexOf("\n\n") === -1 ? segment.length : segment.indexOf("\n\n"))
      expect(head).toContain(".from(")
      expect(head).toMatch(/eq\(\w+\.tenantId, tenantId\)/)
    }
  })

  test("no other module reads a grant table, so no second resolver can exist", () => {
    const srcRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../..")
    const allowed = new Set([
      "lib/server/mcp-access.ts",
      "lib/server/mcp-access-reporting.test.ts",
      "lib/server/mcp-default-grant.ts",
      "lib/server/mcp-default-grant.test.ts",
      "lib/server/mcp-discovery-scheduler.test.ts",
      "schema/index.ts",
      "schema/mcp-server-grant.sql.ts",
      "schema/mcp-tool-grant.sql.ts",
      "routes/api/v1/mcp-grants/+server.ts",
      "routes/api/v1/mcp-grants/server.test.ts",
      "routes/api/v1/mcp-grants/[id]/+server.ts",
      "routes/api/v1/mcp-grants/[id]/server.test.ts",
      "routes/api/v1/mcp-grant-simulations/server.test.ts",
      "routes/api/v1/mcp-servers/[id]/simulations/server.test.ts",
    ])
    const found: string[] = []

    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) {
          walk(full)
          continue
        }
        if (!entry.endsWith(".ts") && !entry.endsWith(".svelte")) continue
        const text = readFileSync(full, "utf8")
        if (text.includes("mcpServerGrantTable") || text.includes("mcpToolGrantTable")) {
          found.push(full.slice(srcRoot.length + 1).replaceAll("\\", "/"))
        }
      }
    }
    walk(srcRoot)

    expect(found.filter((path) => !allowed.has(path))).toEqual([])
  })

  test("the module that seeds the tenant default writes grants and never reads one to decide access", () => {
    const srcRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../..")
    const source = readFileSync(join(srcRoot, "lib/server/mcp-default-grant.ts"), "utf8")
    expect(source).toContain(".insert(mcpServerGrantTable)")
    expect(source).not.toContain(".select(")
    expect(source).not.toContain("mcpToolGrantTable")
    expect(source).not.toContain("resolveMcpAccess")
  })
})
