import { describe, expect, test } from "bun:test"
import {
  MCP_INVENTORY_PROBLEMS,
  MCP_SERVER_STATES,
  formatMcpDuration,
  mcpBanner,
  mcpEffectiveState,
  mcpIsAuthorisable,
  mcpIsOffered,
  mcpServer,
  mcpStateCounts,
  mcpStateFromWire,
  mcpToolShortName,
  mcpToolsForServer,
  mcpUnattributedTools,
  parseMcpInventory,
  unreachableMcpInventory,
} from "./inventory"

type ServerRow = { serverName: string; status: string; toolCount?: number; errorMessage?: string }

const withServer = (servers: readonly ServerRow[], row: ServerRow) => [
  ...servers.filter((server) => server.serverName !== row.serverName),
  row,
]

function live() {
  return {
    generation: 1,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    issuedAtMs: 1_000,
    maxAgeSeconds: 300,
    ageMs: 42,
    stale: false,
    servers: [
      { serverName: "github", status: "connected", toolCount: 2, gateRequirement: "none" },
      { serverName: "jira", status: "needs_authorization", toolCount: 0 },
      { serverName: "context7", status: "disabled", toolCount: 8, gateRequirement: "human_gate" },
    ],
    tools: [
      { wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" },
      { wireName: "github__delete_repo", serverName: "github", severity: "destructive", gateRequirement: "none" },
    ],
    serversPendingAuthorization: [
      { serverName: "jira", credentialMode: "per_user_oauth", reason: "user_authorization_required" },
    ],
  }
}

function detailed() {
  return {
    generation: 2,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    issuedAtMs: 1_000,
    maxAgeSeconds: 300,
    ageMs: 10,
    stale: false,
    servers: [{ serverName: "github", status: "connected", toolCount: 3, gateRequirement: "none" }],
    tools: [
      { wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" },
      { wireName: "github__delete_repo", serverName: "github", severity: "destructive", gateRequirement: "none" },
      { wireName: "github__merge_pr", serverName: "github", severity: "forced", gateRequirement: "human_gate" },
    ],
    serversPendingAuthorization: [],
  }
}

function stale() {
  return { ...live(), stale: true, ageMs: 420_000 }
}

describe("mcp inventory states", () => {
  test("six states exist and none is a duplicate", () => {
    expect(new Set(MCP_SERVER_STATES).size).toBe(MCP_SERVER_STATES.length)
    expect(MCP_SERVER_STATES.length).toBe(6)
    const sorted: string[] = [...MCP_SERVER_STATES]
    sorted.sort()
    expect(sorted).toEqual(["needs_auth", "ready", "stale", "unavailable", "unreachable", "withheld"])
  })

  test("an unrecognised wire status fails closed as unavailable", () => {
    expect(mcpStateFromWire("teleporting")).toBe("unavailable")
    expect(mcpStateFromWire("")).toBe("unavailable")
    expect(mcpStateFromWire("READY")).toBe("unavailable")

    const value = live()
    const inventory = parseMcpInventory({
      ...value,
      servers: withServer(value.servers, { serverName: "github", status: "teleporting", toolCount: 2 }),
    })
    const server = mcpServer(inventory, "github")
    expect(server).toBeDefined()
    expect(mcpEffectiveState(inventory, server!)).toBe("unavailable")
  })

  test("the recognised wire vocabulary maps to its own state", () => {
    expect(mcpStateFromWire("connected")).toBe("ready")
    expect(mcpStateFromWire("ready")).toBe("unavailable")
    expect(mcpStateFromWire("needs_authorization")).toBe("needs_auth")
    expect(mcpStateFromWire("needs_auth")).toBe("unavailable")
    expect(mcpStateFromWire("needs_client_registration")).toBe("unavailable")
    expect(mcpStateFromWire("disabled")).toBe("withheld")
    expect(mcpStateFromWire("failed")).toBe("unavailable")
    expect(mcpStateFromWire("credential_error")).toBe("unavailable")
  })

  test("only a ready server on a fresh plane is offered to the model", () => {
    expect(mcpIsOffered("ready")).toBe(true)
    for (const state of ["needs_auth", "unavailable", "withheld", "stale", "unreachable"] as const) {
      expect(mcpIsOffered(state)).toBe(false)
    }
  })

  test("needs authorisation is distinguishable from unavailable", () => {
    expect(mcpIsAuthorisable("needs_auth")).toBe(true)
    expect(mcpIsAuthorisable("unavailable")).toBe(false)

    const inventory = parseMcpInventory(live())
    const pending = mcpServer(inventory, "jira")
    expect(pending).toBeDefined()
    expect(mcpEffectiveState(inventory, pending!)).toBe("needs_auth")
    expect(mcpEffectiveState(inventory, pending!)).not.toBe("unavailable")
  })

  test("needs authorisation carries the credential mode and reason the engine reported", () => {
    const inventory = parseMcpInventory(live())
    expect(mcpServer(inventory, "jira")).toMatchObject({
      pending: { credentialMode: "per_user_oauth", reason: "user_authorization_required" },
      detail: undefined,
    })
  })

  test("a failed server reads as unavailable with the reported reason", () => {
    const value = live()
    const inventory = parseMcpInventory({
      ...value,
      servers: withServer(value.servers, {
        serverName: "github",
        status: "failed",
        toolCount: 2,
        errorMessage: "upstream refused the handshake",
      }),
    })
    const server = mcpServer(inventory, "github")
    expect(mcpEffectiveState(inventory, server!)).toBe("unavailable")
    expect(server?.detail).toBe("upstream refused the handshake")
  })

  test("an unavailable server with no reported error still names the status it got", () => {
    const value = live()
    const inventory = parseMcpInventory({
      ...value,
      servers: withServer(value.servers, { serverName: "github", status: "teleporting", toolCount: 2 }),
    })
    expect(mcpServer(inventory, "github")).toMatchObject({ reportedStatus: "teleporting", detail: undefined })
  })
})

describe("mcp inventory plane", () => {
  test("a stale inventory is its own state, not a failure", () => {
    const inventory = parseMcpInventory(stale())
    expect(inventory.plane.kind).toBe("stale")

    const server = mcpServer(inventory, "github")
    expect(mcpEffectiveState(inventory, server!)).toBe("stale")
    expect(mcpEffectiveState(inventory, server!)).not.toBe("unavailable")
    expect(mcpEffectiveState(inventory, server!)).not.toBe("unreachable")

    const banner = mcpBanner(inventory)
    expect(banner?.kind).toBe("stale")
  })

  test("a withheld server survives a stale plane because the developer chose it", () => {
    const inventory = parseMcpInventory(stale())
    expect(mcpEffectiveState(inventory, mcpServer(inventory, "context7")!)).toBe("withheld")
    expect(mcpEffectiveState(inventory, mcpServer(inventory, "jira")!)).toBe("stale")
  })

  test("an unreachable plane is distinct from a stale one and overrides every row", () => {
    const inventory = unreachableMcpInventory()
    expect(inventory.plane.kind).toBe("unreachable")
    expect(inventory.servers).toHaveLength(0)
    expect(mcpBanner(inventory)?.kind).toBe("unreachable")

    expect(parseMcpInventory({ not: "an inventory" }).plane.kind).toBe("unreachable")
    expect(parseMcpInventory(undefined).plane.kind).toBe("unreachable")
    expect(parseMcpInventory("nope").plane.kind).toBe("unreachable")
  })

  test("a stale banner reports the age against the ceiling, and never-loaded says so", () => {
    const banner = mcpBanner(parseMcpInventory(stale()))
    expect(banner).toEqual({ kind: "stale", loaded: true, ageMs: 420_000, maxAgeSeconds: 300 })

    const neverLoaded = mcpBanner(parseMcpInventory({ ...stale(), loaded: false }))
    expect(neverLoaded).toEqual({ kind: "stale", loaded: false, ageMs: 420_000, maxAgeSeconds: 300 })
  })

  test("a fresh plane raises no banner", () => {
    expect(mcpBanner(parseMcpInventory(live()))).toBeUndefined()
  })

  test("durations read in the largest whole unit", () => {
    expect(formatMcpDuration(42)).toBe("0s")
    expect(formatMcpDuration(59_000)).toBe("59s")
    expect(formatMcpDuration(420_000)).toBe("7m")
    expect(formatMcpDuration(7_200_000)).toBe("2h")
  })
})

describe("mcp inventory tools", () => {
  test("tools carry the severity and gate the engine reported", () => {
    const inventory = parseMcpInventory(detailed())

    const tools = mcpToolsForServer(inventory, "github")
    expect(tools).toHaveLength(3)
    expect(tools[0]?.severity).toBe("read")
    expect(tools[1]?.severity).toBe("destructive")
    expect(tools[2]?.severity).toBe("forced")
    expect(tools[2]?.gate).toBe("human")
    expect(tools[0]?.gate).toBe("not_required")
  })

  test("a tool with an unrecognised severity is not an inventory tool", () => {
    const inventory = parseMcpInventory({
      ...detailed(),
      tools: [{ wireName: "github__odd", serverName: "github", severity: "spicy", gateRequirement: "none" }],
    })
    expect(mcpToolsForServer(inventory, "github")).toHaveLength(0)
  })

  test("tools are listed under the server the engine reported", () => {
    const inventory = parseMcpInventory(live())

    const tools = mcpToolsForServer(inventory, "github")
    expect(tools).toHaveLength(2)
    expect(tools[0]?.wireName).toBe("github__search")
    expect(tools[0]?.severity).toBe("read")
    expect(mcpToolsForServer(inventory, "jira")).toHaveLength(0)
  })

  test("a tool matching no server is listed rather than dropped or guessed at", () => {
    const inventory = parseMcpInventory({
      ...live(),
      tools: [{ wireName: "orphan__thing", serverName: "orphan", severity: "unknown", gateRequirement: "none" }],
    })
    const orphans = mcpUnattributedTools(inventory)
    expect(orphans).toHaveLength(1)
    expect(orphans[0]?.wireName).toBe("orphan__thing")
  })

  test("a tool row that is not an inventory tool is dropped", () => {
    const inventory = parseMcpInventory({
      ...detailed(),
      tools: [
        { serverName: "github", severity: "read", gateRequirement: "none" },
        "",
        { wireName: "github__ok", serverName: "github", severity: "read", gateRequirement: "none" },
      ],
    })
    expect(inventory.tools).toHaveLength(1)
    expect(inventory.tools[0]?.wireName).toBe("github__ok")
  })

  test("the short name drops the server prefix the console minted", () => {
    expect(mcpToolShortName({ wireName: "github__search", serverName: "github" })).toBe("search")
    expect(mcpToolShortName({ wireName: "orphan__thing", serverName: "github" })).toBe("orphan__thing")
  })
})

describe("mcp inventory metadata", () => {
  test("the governance mode, policy version and generation survive the parse", () => {
    const inventory = parseMcpInventory(live())
    expect(inventory.governanceMode).toBe("enforce")
    expect(inventory.policyVersion).toBe("mcp-grant-v1")
    expect(inventory.generation).toBe("1")
  })

  test("servers are listed in a stable order and counted by effective state", () => {
    const inventory = parseMcpInventory(live())
    expect(inventory.servers.map((server) => server.name)).toEqual(["context7", "github", "jira"])
    expect(mcpStateCounts(inventory)).toEqual([
      { state: "ready", count: 1 },
      { state: "needs_auth", count: 1 },
      { state: "withheld", count: 1 },
    ])
  })

  test("a server measured by the engine keeps its tool count and gate", () => {
    const inventory = parseMcpInventory(live())
    expect(mcpServer(inventory, "context7")).toMatchObject({ toolCount: 8, gate: "human" })
    expect(mcpServer(inventory, "github")).toMatchObject({ toolCount: 2, gate: "not_required" })
    expect(mcpServer(inventory, "jira")).toMatchObject({ toolCount: 0, gate: "not_required" })
  })

  test("a server pending authorisation that the status map omitted is still listed", () => {
    const inventory = parseMcpInventory({
      ...live(),
      servers: [{ serverName: "github", status: "connected", toolCount: 2 }],
    })
    expect(mcpServer(inventory, "jira")?.status).toBe("needs_auth")
  })

  test("a blank server name is not listed", () => {
    const inventory = parseMcpInventory({ ...live(), servers: [{ serverName: "   ", status: "connected" }] })
    expect(inventory.servers).toHaveLength(1)
    expect(inventory.servers[0]?.name).toBe("jira")
  })
})

describe("MCP inventory refresh problems", () => {
  const unloaded = (refreshProblem?: string) => ({
    generation: 0,
    maxAgeSeconds: 300,
    ageMs: 0,
    stale: false,
    loaded: false,
    ...(refreshProblem ? { refreshProblem } : {}),
    servers: [],
    tools: [],
    serversPendingAuthorization: [],
  })

  test("a refused refresh is a problem banner, never a stale one", () => {
    for (const problem of MCP_INVENTORY_PROBLEMS) {
      const inventory = parseMcpInventory(unloaded(problem))
      expect(inventory.plane).toEqual({ kind: "problem", problem })
      expect(mcpBanner(inventory)).toEqual({ kind: "problem", problem })
    }
  })

  test("a policy that has not loaded and reports no problem is pending", () => {
    const inventory = parseMcpInventory(unloaded())
    expect(inventory.plane.kind).toBe("pending")
    expect(mcpBanner(inventory)).toEqual({ kind: "pending" })
  })

  test("a loaded policy with no servers is fresh and raises no banner", () => {
    const inventory = parseMcpInventory({ ...unloaded(), loaded: true, generation: 3 })
    expect(inventory.plane.kind).toBe("fresh")
    expect(inventory.servers).toHaveLength(0)
    expect(mcpBanner(inventory)).toBeUndefined()
  })

  test("a loaded fresh policy ignores a failed background refresh until its ceiling", () => {
    expect(parseMcpInventory({ ...live(), loaded: true, refreshProblem: "access_refused" }).plane.kind).toBe("fresh")
    const stalePlane = parseMcpInventory({ ...live(), loaded: true, stale: true, refreshProblem: "access_refused" })
    expect(stalePlane.plane).toEqual({ kind: "problem", problem: "access_refused" })
    expect(mcpEffectiveState(stalePlane, mcpServer(stalePlane, "github")!)).toBe("stale")
  })

  test("a problem the contract does not name is refused at the boundary", () => {
    expect(parseMcpInventory(unloaded("server_on_fire")).plane.kind).toBe("unreachable")
  })
})
