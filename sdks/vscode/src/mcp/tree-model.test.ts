import { describe, it, expect } from "bun:test"
import { parseInventory, unreachableInventory, type McpInventory } from "./inventory"
import { rootNodes, serverChildren, type McpNode, type McpServerNode, type McpToolNode } from "./tree-model"

function wire(servers: Record<string, Record<string, unknown>>): Record<string, unknown>[] {
  return Object.entries(servers).map(([serverName, entry]) => ({ serverName, ...entry }))
}

function inventory(stale: boolean): McpInventory {
  return parseInventory({
    generation: 1,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    maxAgeSeconds: 300,
    ageMs: stale ? 420_000 : 42,
    stale,
    servers: wire({
      context7: { status: "disabled", toolCount: 1, gateRequirement: "human_gate" },
      github: { status: "connected", toolCount: 2, gateRequirement: "none" },
      jira: { status: "needs_authorization", toolCount: 0 },
    }),
    tools: [
      { wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" },
      { wireName: "github__delete_repo", serverName: "github", severity: "destructive", gateRequirement: "none" },
      { wireName: "context7__resolve", serverName: "context7", severity: "read", gateRequirement: "human_gate" },
    ],
    serversPendingAuthorization: [
      { serverName: "jira", credentialMode: "per_user_oauth", reason: "user_authorization_required" },
    ],
  })
}

function servers(nodes: McpNode[]): McpServerNode[] {
  return nodes.filter((node): node is McpServerNode => node.kind === "server")
}

function tools(nodes: McpNode[]): McpToolNode[] {
  return nodes.filter((node): node is McpToolNode => node.kind === "tool")
}

function noteTexts(nodes: McpNode[]): string[] {
  return nodes.filter((node) => node.kind === "note").map((node) => node.text)
}

describe("rootNodes", () => {
  it("lists every server in a stable order with its effective state and measurement", () => {
    const nodes = rootNodes(inventory(false))
    expect(servers(nodes).map((node) => [node.name, node.state, node.measure])).toEqual([
      ["context7", "unavailable", "1 tool · human gate"],
      ["github", "ready", "2 tools"],
      ["jira", "needsAuth", "no tools"],
    ])
  })

  it("shows no tool rows at the root, because tools hang off their server", () => {
    expect(tools(rootNodes(inventory(false)))).toEqual([])
  })

  it("gives each state a distinct row: ready, needs authorisation, unavailable", () => {
    const states = servers(rootNodes(inventory(false))).map((node) => node.state)
    expect(new Set(states).size).toBe(states.length)
  })

  it("puts a stale banner above every server row and still lists the servers", () => {
    const nodes = rootNodes(inventory(true))
    const banner = nodes.findIndex((node) => node.kind === "banner")
    const firstServer = nodes.findIndex((node) => node.kind === "server")
    expect(banner).toBe(0)
    expect(firstServer).toBeGreaterThan(banner)
    expect(servers(nodes).length).toBe(3)
  })

  it("shows no banner while the policy is fresh", () => {
    expect(rootNodes(inventory(false)).some((node) => node.kind === "banner")).toBe(false)
  })

  it("banners an unreachable engine differently from a stale policy, both promising local tools", () => {
    const unreachable = rootNodes(unreachableInventory()).find((node) => node.kind === "banner")
    const staleBanner = rootNodes(inventory(true)).find((node) => node.kind === "banner")
    expect(unreachable?.text).not.toEqual(staleBanner?.text)
    expect(unreachable?.text.toLowerCase()).toContain("local tools are unaffected")
    expect(staleBanner?.text.toLowerCase()).toContain("local tools are unaffected")
    expect(staleBanner?.text.toLowerCase()).toContain("stale")
  })

  it("says so plainly when the deployment has no MCP servers at all", () => {
    const nodes = rootNodes(parseInventory({ servers: wire({}), tools: [], serversPendingAuthorization: [] }))
    expect(servers(nodes)).toEqual([])
    expect(noteTexts(nodes).join(" ")).toContain("No MCP servers")
  })

  it("lists tools that match no server rather than dropping them", () => {
    const nodes = rootNodes(parseInventory({ ...rawWithOrphan() }))
    expect(noteTexts(nodes).join(" ")).toContain("no listed server")
    expect(tools(nodes).map((node) => node.name)).toEqual(["orphan__thing"])
  })

  it("expands a server that has something to explain and leaves a healthy one collapsed", () => {
    const byName = new Map(servers(rootNodes(inventory(false))).map((node) => [node.name, node]))
    expect(byName.get("jira")?.defaultExpanded).toBe(true)
    expect(byName.get("github")?.defaultExpanded).toBe(false)
    expect(byName.get("context7")?.defaultExpanded).toBe(true)
  })

  it("does not expand every server merely because the policy is stale: the banner says it once", () => {
    expect(servers(rootNodes(inventory(true))).every((node) => node.defaultExpanded === false)).toBe(true)
  })

  it("marks a server with children expandable and one with nothing to show not", () => {
    const byName = new Map(servers(rootNodes(inventory(false))).map((node) => [node.name, node]))
    expect(byName.get("github")?.expandable).toBe(true)
    expect(byName.get("jira")?.expandable).toBe(true)
    const empty = parseInventory({
      servers: wire({ bare: { status: "connected", toolCount: 0 } }),
      tools: [],
      serversPendingAuthorization: [],
    })
    expect(servers(rootNodes(empty))[0].expandable).toBe(false)
  })
})

describe("serverChildren", () => {
  it("lists a server's tools with their severity and gate", () => {
    const children = serverChildren(inventory(false), "github")
    expect(tools(children).map((node) => [node.name, node.severity, node.gate])).toEqual([
      ["search", "read", "notRequired"],
      ["delete_repo", "destructive", "notRequired"],
    ])
  })

  it("offers an authorisation action for a server that needs one, and for no other state", () => {
    const withAction = serverChildren(inventory(false), "jira").filter((node) => node.kind === "action")
    expect(withAction.length).toBe(1)
    expect(withAction[0].kind === "action" && withAction[0].server).toBe("jira")
    for (const name of ["github", "context7"]) {
      expect(serverChildren(inventory(false), name).some((node) => node.kind === "action")).toBe(false)
    }
  })

  it("explains a needs-authorisation server differently from an unavailable one", () => {
    const pending = noteTexts(serverChildren(inventory(false), "jira")).join(" ")
    const down = parseInventory({
      generation: 1,
      servers: wire({ broken: { status: "teleporting", toolCount: 0 } }),
      tools: [],
      serversPendingAuthorization: [],
    })
    const unavailable = noteTexts(serverChildren(down, "broken")).join(" ")
    expect(pending).not.toEqual(unavailable)
    expect(pending).toContain("authorisation")
    expect(unavailable).toContain("not offering")
  })

  it("passes on the credential mode and reason the engine reported", () => {
    const notes = noteTexts(serverChildren(inventory(false), "jira")).join(" ")
    expect(notes).toContain("per_user_oauth")
    expect(notes).toContain("user_authorization_required")
  })

  it("tells a stale server's reader that MCP calls are refused and local tools are not", () => {
    const notes = noteTexts(serverChildren(inventory(true), "github"))
      .join(" ")
      .toLowerCase()
    expect(notes).toContain("refused")
    expect(notes).toContain("local tools are unaffected")
  })

  it("withholds no explanation from a ready server beyond its tools", () => {
    expect(noteTexts(serverChildren(inventory(false), "github"))).toEqual([])
  })

  it("returns nothing for a server the inventory does not know", () => {
    expect(serverChildren(inventory(false), "nope")).toEqual([])
  })

  it("gives every node a unique, stable id", () => {
    const ids = [
      ...rootNodes(inventory(true)).map((node) => node.id),
      ...serverChildren(inventory(true), "github").map((node) => node.id),
      ...serverChildren(inventory(true), "jira").map((node) => node.id),
    ]
    expect(new Set(ids).size).toBe(ids.length)
    expect(rootNodes(inventory(true)).map((node) => node.id)).toEqual(rootNodes(inventory(true)).map((node) => node.id))
  })
})

describe("the authorisation action", () => {
  it("sends the developer to a browser rather than to the Admin Console", () => {
    const action = serverChildren(inventory(false), "jira").find((node) => node.kind === "action")
    if (!action || action.kind !== "action") throw new Error("expected an authorisation action")
    expect(action.text.toLowerCase()).toContain("browser")
    expect(action.text.toLowerCase()).not.toContain("console")
  })

  it("carries only the server name, never a launch url", () => {
    const action = serverChildren(inventory(false), "jira").find((node) => node.kind === "action")
    expect(Object.keys(action ?? {}).sort()).toEqual(["id", "kind", "server", "text"])
  })
})

function rawWithOrphan(): Record<string, unknown> {
  return {
    generation: 1,
    servers: wire({ github: { status: "connected", toolCount: 1 } }),
    tools: [{ wireName: "orphan__thing", serverName: "orphan", severity: "unknown", gateRequirement: "none" }],
    serversPendingAuthorization: [],
  }
}
