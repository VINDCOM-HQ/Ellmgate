import { describe, it, expect } from "bun:test"
import {
  effectiveState,
  findServer,
  inventoryBanner,
  inventoryStation,
  inventorySummary,
  isAuthorisable,
  isOffered,
  parseInventory,
  serverMeasure,
  shortToolName,
  toolsFor,
  unattributedTools,
  signedOutInventory,
  unreachableInventory,
  waitingInventory,
  type McpState,
} from "./inventory"

type WireServers = Record<string, Record<string, unknown>>

function wire(servers: WireServers): Record<string, unknown>[] {
  return Object.entries(servers).map(([serverName, entry]) => ({ serverName, ...entry }))
}

function liveServers(): WireServers {
  return {
    github: { status: "connected", toolCount: 2, gateRequirement: "none" },
    jira: { status: "needs_authorization", toolCount: 0 },
    context7: { status: "disabled", toolCount: 8, gateRequirement: "human_gate" },
  }
}

function live(): Record<string, unknown> {
  return {
    generation: 1,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    issuedAtMs: 1_000,
    maxAgeSeconds: 300,
    ageMs: 42,
    stale: false,
    servers: wire(liveServers()),
    tools: [
      { wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" },
      { wireName: "github__delete_repo", serverName: "github", severity: "destructive", gateRequirement: "none" },
    ],
    serversPendingAuthorization: [
      { serverName: "jira", credentialMode: "per_user_oauth", reason: "user_authorization_required" },
    ],
  }
}

function detailed(): Record<string, unknown> {
  return {
    generation: 2,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    maxAgeSeconds: 300,
    ageMs: 10,
    stale: false,
    servers: wire({ github: { status: "connected", toolCount: 3, gateRequirement: "none" } }),
    tools: [
      { wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" },
      { wireName: "github__delete_repo", serverName: "github", severity: "destructive", gateRequirement: "none" },
      { wireName: "github__merge_pr", serverName: "github", severity: "forced", gateRequirement: "human_gate" },
    ],
    serversPendingAuthorization: [],
  }
}

function stale(): Record<string, unknown> {
  return { ...live(), stale: true, ageMs: 420_000 }
}

describe("parseInventory", () => {
  it("lists every server the engine reported, sorted by name", () => {
    const inventory = parseInventory(live())
    expect(inventory.servers.map((server) => server.name)).toEqual(["context7", "github", "jira"])
  })

  it("keeps the governance mode, policy version and generation", () => {
    const inventory = parseInventory(live())
    expect(inventory.governanceMode).toBe("enforce")
    expect(inventory.policyVersion).toBe("mcp-grant-v1")
    expect(inventory.generation).toBe("1")
  })

  it("maps the wire statuses the engine documents", () => {
    const inventory = parseInventory(live())
    expect(effectiveState(inventory, findServer(inventory, "github")!)).toBe("ready")
    expect(effectiveState(inventory, findServer(inventory, "jira")!)).toBe("needsAuth")
    expect(effectiveState(inventory, findServer(inventory, "context7")!)).toBe("unavailable")
    expect(findServer(inventory, "context7")?.detail).toBe("turned off on this device")
  })

  it("fails closed: an unrecognised status is unavailable, never ready", () => {
    const servers = liveServers()
    const inventory = parseInventory({
      ...live(),
      servers: wire({ ...servers, github: { ...servers.github, status: "teleporting" } }),
    })
    const github = findServer(inventory, "github")!
    expect(effectiveState(inventory, github)).toBe("unavailable")
    expect(github.detail).toContain("teleporting")
  })

  it("reports the engine's own reason for a failed server", () => {
    const inventory = parseInventory({
      ...live(),
      servers: wire({ ...liveServers(), github: { status: "failed", errorMessage: "upstream refused the handshake" } }),
    })
    expect(findServer(inventory, "github")?.detail).toBe("upstream refused the handshake")
  })

  it("treats a response with no servers list as unreachable rather than empty", () => {
    expect(parseInventory({ not: "an inventory" }).plane).toEqual({ kind: "unreachable" })
    expect(parseInventory(undefined).plane).toEqual({ kind: "unreachable" })
    expect(parseInventory("nope").plane).toEqual({ kind: "unreachable" })
  })

  it("carries the credential mode and reason for a server pending authorisation", () => {
    const inventory = parseInventory(live())
    const jira = findServer(inventory, "jira")!
    expect(effectiveState(inventory, jira)).toBe("needsAuth")
    expect(jira.detail).toContain("per_user_oauth")
    expect(jira.detail).toContain("user_authorization_required")
  })

  it("lists a pending server the status map never mentioned", () => {
    const value = live()
    const inventory = parseInventory({
      ...value,
      servers: [],
      serversPendingAuthorization: [{ serverName: "confluence", credentialMode: "per_user_oauth", reason: "" }],
    })
    expect(inventory.servers.map((server) => server.name)).toEqual(["confluence"])
    expect(inventory.servers[0].status).toBe("needsAuth")
  })
})

describe("staleness", () => {
  it("is its own state, distinct from unavailable and from status unknown", () => {
    const inventory = parseInventory(stale())
    expect(inventory.plane.kind).toBe("stale")
    const github = findServer(inventory, "github")!
    const state: McpState = effectiveState(inventory, github)
    expect(state).toBe("stale")
    expect(state).not.toBe("unavailable")
    expect(state).not.toBe("unreachable")
  })

  it("says local tools still work so the agent does not read as broken", () => {
    const banner = inventoryBanner(parseInventory(stale()))
    expect(banner?.text).toContain("stale")
    expect(banner?.text).toContain("local tools")
    expect(banner?.tone).toBe("error")
  })

  it("reads every server as stale while the policy is stale", () => {
    const inventory = parseInventory(stale())
    expect(effectiveState(inventory, findServer(inventory, "context7")!)).toBe("stale")
    expect(effectiveState(inventory, findServer(inventory, "jira")!)).toBe("stale")
  })

  it("reports how old the policy is against its ceiling", () => {
    const banner = inventoryBanner(parseInventory(stale()))
    expect(banner?.text).toContain("7m old")
    expect(banner?.text).toContain("ceiling 5m")
  })
})

describe("unreachableInventory", () => {
  it("is distinct from a stale inventory and still promises local tools", () => {
    const inventory = unreachableInventory()
    expect(inventory.plane).toEqual({ kind: "unreachable" })
    expect(inventory.servers).toEqual([])
    const banner = inventoryBanner(inventory)!
    expect(banner.text).not.toContain("stale")
    expect(banner.text).toContain("status unknown")
    expect(banner.text).toContain("local tools")
  })

  it("summarises as status unknown rather than as no servers", () => {
    expect(inventorySummary(unreachableInventory())).toBe("status unknown")
    expect(inventorySummary(parseInventory({ servers: [] }))).toBe("no servers")
  })
})

describe("waiting and signed-out inventories", () => {
  it("says the engine is still starting instead of status unknown", () => {
    const banner = inventoryBanner(waitingInventory())
    expect(banner).toEqual({
      text: "Waiting for the Ellmgate engine to start · local tools are unaffected",
      tone: "progress",
    })
    expect(inventorySummary(waitingInventory())).toBe("waiting for the engine")
    expect(inventoryStation(waitingInventory())?.text).not.toContain("has not answered")
  })

  it("asks for sign-in when the engine runs but nobody is signed in", () => {
    const banner = inventoryBanner(signedOutInventory())
    expect(banner?.text).toBe("Sign in to Ellmgate to see MCP servers · local tools are unaffected")
    expect(banner?.tone).toBe("warn")
    expect(inventorySummary(signedOutInventory())).toBe("sign-in required")
  })
})

describe("tools", () => {
  it("lists each server's tools with the severity the engine reported", () => {
    const inventory = parseInventory(detailed())
    const tools = toolsFor(inventory, "github")
    expect(tools.map((tool) => [shortToolName(tool), tool.severity])).toEqual([
      ["search", "read"],
      ["delete_repo", "destructive"],
      ["merge_pr", "forced"],
    ])
    expect(tools[2].gate).toBe("human")
  })

  it("lists a server's tools under the server the engine reported", () => {
    const inventory = parseInventory(live())
    const tools = toolsFor(inventory, "github")
    expect(tools.map((tool) => tool.wireName)).toEqual(["github__search", "github__delete_repo"])
    expect(tools[0].severity).toBe("read")
    expect(toolsFor(inventory, "jira")).toEqual([])
  })

  it("lists a tool that matches no server rather than dropping it", () => {
    const inventory = parseInventory({
      ...live(),
      tools: [{ wireName: "orphan__thing", serverName: "orphan", severity: "unknown", gateRequirement: "none" }],
    })
    expect(unattributedTools(inventory).map((tool) => tool.wireName)).toEqual(["orphan__thing"])
  })

  it("ignores tool entries that are not inventory tools", () => {
    const inventory = parseInventory({
      ...live(),
      tools: [
        "github__search",
        null,
        { wireName: "github__search" },
        { wireName: "", serverName: "github", severity: "read", gateRequirement: "none" },
        { wireName: "github__search", serverName: "github", severity: "loud", gateRequirement: "none" },
      ],
    })
    expect(inventory.tools).toEqual([])
  })
})

describe("server measurement", () => {
  it("reports the tool count and any human gate", () => {
    const inventory = parseInventory(live())
    expect(serverMeasure(findServer(inventory, "github")!)).toBe("2 tools")
    expect(serverMeasure(findServer(inventory, "context7")!)).toBe("8 tools · human gate")
    expect(serverMeasure(findServer(inventory, "jira")!)).toBe("no tools")
  })

  it("uses the singular for one tool", () => {
    const inventory = parseInventory({ ...live(), servers: wire({ solo: { status: "connected", toolCount: 1 } }) })
    expect(serverMeasure(findServer(inventory, "solo")!)).toBe("1 tool")
  })
})

describe("offering", () => {
  it("only offers a ready server's tools to the model", () => {
    expect(isOffered("ready")).toBe(true)
    for (const state of ["needsAuth", "unavailable", "stale", "unreachable"] as McpState[]) {
      expect(isOffered(state)).toBe(false)
    }
  })

  it("only lets a server that needs authorisation be authorised", () => {
    expect(isAuthorisable("needsAuth")).toBe(true)
    for (const state of ["ready", "unavailable", "stale", "unreachable"] as McpState[]) {
      expect(isAuthorisable(state)).toBe(false)
    }
  })
})

describe("inventoryStation", () => {
  it("stays silent when every server is nominal", () => {
    const nominal = parseInventory({
      generation: 1,
      maxAgeSeconds: 300,
      ageMs: 5,
      stale: false,
      servers: wire({ github: { status: "connected", toolCount: 2 } }),
      tools: [],
      serversPendingAuthorization: [],
    })
    expect(inventoryStation(nominal)).toBeUndefined()
  })

  it("reports the plane before any single server", () => {
    expect(inventoryStation(unreachableInventory())?.tone).toBe("error")
    expect(inventoryStation(parseInventory(stale()))?.text).toContain("stale")
    const pending = parseInventory({ ...live(), servers: wire({ jira: liveServers().jira }) })
    const auth = inventoryStation(pending)!
    expect(auth.text).toContain("authorisation")
    expect(auth.tone).toBe("warn")
  })

  it("counts unavailable servers ahead of pending ones", () => {
    const down = parseInventory({
      ...live(),
      servers: wire({ ...liveServers(), github: { status: "failed", errorMessage: "down" } }),
    })
    expect(inventoryStation(down)?.text).toContain("unavailable")
    expect(inventoryStation(down)?.tone).toBe("error")
  })
})

describe("inventorySummary", () => {
  it("counts the servers in each state", () => {
    expect(inventorySummary(parseInventory(live()))).toBe("1 needs authorisation · 1 ready · 1 unavailable")
  })
})
