import { describe, it, expect, afterAll, afterEach } from "bun:test"
import type { Server } from "bun"
import { AgentBridge } from "./agent-bridge"
import type { AgentConnection } from "./agent-server"
import { ENGINE_UNREACHABLE_CODE, LAUNCH_UNUSABLE_CODE } from "../mcp/authorisation"
import { recordedExchange, replay } from "./engine-exchanges.test-support"

const CREATED_SESSION_ID = "sn_01jcz8k3m5n6p7q8r9s0t00001"

const LAUNCH_TOKEN = "b0YIVc4nUeGtQlKZ2fWq9sXpAoRmT7yD1jHgNvEz3Lk"
const LAUNCH_URL = `https://gateway.example.com/mcp/oauth/launch/0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d?lt=${LAUNCH_TOKEN}`

interface RecordedRequest {
  method: string
  path: string
  headers: Record<string, string>
}

type EngineHandler = (request: Request, url: URL) => Response | Promise<Response>

const recorded: RecordedRequest[] = []
let handle: EngineHandler = () => new Response("no handler", { status: 500 })

const engine: Server = Bun.serve({
  port: 0,
  fetch(request) {
    const url = new URL(request.url)
    recorded.push({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: Object.fromEntries(request.headers.entries()),
    })
    return handle(request, url)
  },
})

afterEach(() => {
  recorded.splice(0)
})

afterAll(() => {
  engine.stop(true)
})

function serve(handler: EngineHandler): AgentConnection {
  handle = handler
  return { baseUrl: `http://127.0.0.1:${engine.port}`, authHeader: undefined, directory: "/work/repo" }
}

function bridge(connection: AgentConnection): AgentBridge {
  return new AgentBridge(connection, { onEvent: () => undefined, onStreamError: () => undefined })
}

const INVENTORY = {
  generation: 1,
  policyVersion: "mcp-grant-v1",
  governanceMode: "enforce",
  issuedAt: 1_000,
  maxAgeSeconds: 300,
  ageMs: 42,
  stale: false,
  loaded: true,
  servers: [
    { serverName: "github", status: "connected", toolCount: 1, gateRequirement: "none" },
    { serverName: "jira", status: "needs_authorization", toolCount: 0 },
  ],
  tools: [{ wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" }],
  serversPendingAuthorization: [
    { serverName: "jira", credentialMode: "per_user_oauth", reason: "user_authorization_required" },
  ],
}

describe("AgentBridge.fetchMcpInventory", () => {
  it("parses the engine's inventory envelope", async () => {
    const connection = serve(() => Response.json({ data: INVENTORY }))
    const inventory = await bridge(connection).fetchMcpInventory()
    expect(inventory.plane).toEqual({ kind: "fresh" })
    expect(inventory.servers.map((server) => [server.name, server.status])).toEqual([
      ["github", "ready"],
      ["jira", "needsAuth"],
    ])
    expect(inventory.tools[0].severity).toBe("read")
  })

  it("asks the engine's inventory route and identifies the workspace by header", async () => {
    const connection = serve(() => Response.json({ data: INVENTORY }))
    await bridge(connection).fetchMcpInventory()
    expect(recorded[0].method).toBe("GET")
    expect(recorded[0].path).toBe("/api/v1/mcp-inventory")
    expect(recorded[0].headers["x-ellmgate-workspace"]).toBe(encodeURIComponent("/work/repo"))
    expect(recorded[0].headers["x-ellmgate-client"]).toMatch(/^vscode\//)
  })

  it("sends the connection's authorization header when the engine requires one", async () => {
    const connection = { ...serve(() => Response.json({ data: INVENTORY })), authHeader: "Basic dGVzdDp0ZXN0" }
    await bridge(connection).fetchMcpInventory()
    expect(recorded[0].headers.authorization).toBe("Basic dGVzdDp0ZXN0")
  })

  it("reports status unknown rather than throwing when the engine is unreachable", async () => {
    const connection: AgentConnection = { baseUrl: "http://127.0.0.1:1", authHeader: undefined, directory: "/work" }
    const inventory = await bridge(connection).fetchMcpInventory()
    expect(inventory.plane).toEqual({ kind: "unreachable" })
  })

  it("reports status unknown when the engine has no MCP surface at all", async () => {
    const connection = serve(() => new Response("Not Found", { status: 404 }))
    const inventory = await bridge(connection).fetchMcpInventory()
    expect(inventory.plane).toEqual({ kind: "unreachable" })
  })

  it("reports status unknown when the engine answers with something that is not JSON", async () => {
    const connection = serve(() => new Response("<html>nope</html>", { status: 200 }))
    const inventory = await bridge(connection).fetchMcpInventory()
    expect(inventory.plane).toEqual({ kind: "unreachable" })
  })

  it("fails closed on a status it has never seen, rather than calling it ready", async () => {
    const connection = serve(() =>
      Response.json({
        data: { ...INVENTORY, servers: [{ serverName: "github", status: "teleporting", toolCount: 1 }] },
      }),
    )
    const inventory = await bridge(connection).fetchMcpInventory()
    expect(inventory.servers[0].status).toBe("unavailable")
  })
})

describe("AgentBridge.beginMcpAuthorisation", () => {
  function launchResponse(overrides: Record<string, unknown> = {}): Response {
    return Response.json(
      {
        data: {
          serverName: "jira",
          launchUrl: LAUNCH_URL,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          ...overrides,
        },
      },
      { status: 201 },
    )
  }

  it("asks the engine's own authorize route, not the gateway and not the console", async () => {
    const connection = serve(() => launchResponse())
    const outcome = await bridge(connection).beginMcpAuthorisation("jira")
    expect(outcome.ok).toBe(true)
    expect(recorded[0].method).toBe("POST")
    expect(recorded[0].path).toBe("/api/v1/mcp-servers/jira/authorizations")
    expect(recorded[0].headers["x-ellmgate-workspace"]).toBe(encodeURIComponent("/work/repo"))
  })

  it("returns the launch the engine minted for a pending server", async () => {
    const connection = serve(() => launchResponse())
    const outcome = await bridge(connection).beginMcpAuthorisation("jira")
    if (!outcome.ok) throw new Error(`expected a grant, got ${outcome.refusal.code}`)
    expect(outcome.grant.launchUrl).toBe(LAUNCH_URL)
    expect(outcome.grant.serverName).toBe("jira")
    expect(outcome.grant.expiresAtMs).toBeGreaterThan(Date.now())
  })

  it("escapes a server name so it cannot walk out of the route", async () => {
    const connection = serve(() => launchResponse())
    await bridge(connection).beginMcpAuthorisation("../../session")
    expect(recorded[0].path).toBe("/api/v1/mcp-servers/..%2F..%2Fsession/authorizations")
  })

  for (const [status, code] of [
    [503, "mcp_policy_stale"],
    [404, "mcp_server_unknown"],
    [409, "mcp_server_not_pending"],
    [503, "mcp_gateway_unreachable"],
    [401, "mcp_gateway_unauthenticated"],
    [404, "mcp_authorization_unconfigured"],
    [403, "mcp_authorization_denied"],
    [429, "mcp_authorization_rate_limited"],
    [502, "mcp_authorization_provider_unavailable"],
    [503, "mcp_authorization_unavailable"],
    [502, "mcp_authorization_rejected"],
    [502, "mcp_authorization_unusable"],
    [502, "mcp_authorization_expired"],
  ] as const) {
    it(`surfaces ${code} as its own refusal rather than a generic failure`, async () => {
      const connection = serve(() =>
        Response.json(
          { error: { code, message: "engine text", status } },
          { status, headers: { "x-ellmgate-error-code": code } },
        ),
      )
      const outcome = await bridge(connection).beginMcpAuthorisation("jira")
      if (outcome.ok) throw new Error("expected a refusal")
      expect(outcome.refusal.code).toBe(code)
      expect(outcome.refusal.message.length).toBeGreaterThan(0)
    })
  }

  it("reads the refusal code from the header when the body carries none", async () => {
    const connection = serve(() =>
      Response.json(
        { error: "engine text" },
        { status: 409, headers: { "x-ellmgate-error-code": "mcp_server_not_pending" } },
      ),
    )
    const outcome = await bridge(connection).beginMcpAuthorisation("jira")
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe("mcp_server_not_pending")
  })

  it("refuses a launch url the engine returned that is not an openable https link", async () => {
    const connection = serve(() => launchResponse({ launchUrl: "not-a-url" }))
    const outcome = await bridge(connection).beginMcpAuthorisation("jira")
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe(LAUNCH_UNUSABLE_CODE)
  })

  it("refuses a launch url that has already expired", async () => {
    const connection = serve(() => launchResponse({ expiresAt: new Date(Date.now() - 1_000).toISOString() }))
    const outcome = await bridge(connection).beginMcpAuthorisation("jira")
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe(LAUNCH_UNUSABLE_CODE)
  })

  it("refuses a 200 that is not JSON at all", async () => {
    const connection = serve(() => new Response("<html>nope</html>", { status: 200 }))
    const outcome = await bridge(connection).beginMcpAuthorisation("jira")
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe(LAUNCH_UNUSABLE_CODE)
  })

  it("reports the engine, not the provider, when the engine does not answer", async () => {
    const connection: AgentConnection = { baseUrl: "http://127.0.0.1:1", authHeader: undefined, directory: "/work" }
    const outcome = await bridge(connection).beginMcpAuthorisation("jira")
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe(ENGINE_UNREACHABLE_CODE)
  })

  it("keeps the launch url out of the bridge's own state", async () => {
    const connection = serve(() => launchResponse())
    const client = bridge(connection)
    await client.beginMcpAuthorisation("jira")
    expect(JSON.stringify(client)).not.toContain(LAUNCH_TOKEN)
    expect(Object.values(client as unknown as Record<string, unknown>).join(" ")).not.toContain(LAUNCH_TOKEN)
  })
})

describe("a broken MCP surface never blocks the work", () => {
  it("still creates a session and sends a prompt while the inventory route is dead", async () => {
    const connection = serve((_request, url) => {
      if (url.pathname.startsWith("/api/v1/mcp-servers")) return new Response("boom", { status: 500 })
      if (url.pathname === "/api/v1/sessions") return replay(recordedExchange("createSession", "titled"))
      return replay(recordedExchange("startTurn", "accepted"))
    })
    const client = bridge(connection)
    const inventory = await client.fetchMcpInventory()
    expect(inventory.plane).toEqual({ kind: "unreachable" })
    await client.submitPrompt("hello", [])
    expect(client.sessionId).toBe(CREATED_SESSION_ID)
    expect(recorded.some((request) => request.path === `/api/v1/sessions/${CREATED_SESSION_ID}/turns`)).toBe(true)
  })
})
