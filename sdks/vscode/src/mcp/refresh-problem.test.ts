import { describe, it, expect } from "bun:test"
import {
  MCP_INVENTORY_PROBLEMS,
  effectiveState,
  findServer,
  inventoryBanner,
  inventoryStation,
  inventorySummary,
  parseInventory,
} from "./inventory"
import { rootNodes } from "./tree-model"

function unloaded(refreshProblem?: string): Record<string, unknown> {
  return {
    generation: 0,
    maxAgeSeconds: 300,
    ageMs: 0,
    stale: false,
    loaded: false,
    ...(refreshProblem ? { refreshProblem } : {}),
    servers: [],
    tools: [],
    serversPendingAuthorization: [],
  }
}

function loadedWithGithub(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    ...unloaded(),
    generation: 4,
    loaded: true,
    servers: [{ serverName: "github", status: "connected", toolCount: 1, gateRequirement: "none" }],
    ...extra,
  }
}

const EXPECTED = new Map<string, string>([
  ["sign_in_required", "sign in again"],
  ["access_refused", "ask your administrator"],
  ["persona_unavailable", "no agent persona is available to you"],
  ["gateway_unavailable", "the gateway could not be reached"],
])

describe("MCP inventory refresh problems", () => {
  it("shows a refused refresh as its problem, never as a stale policy", () => {
    for (const problem of MCP_INVENTORY_PROBLEMS) {
      const inventory = parseInventory(unloaded(problem))
      expect(inventory.plane).toEqual({ kind: "problem", problem })
      const banner = inventoryBanner(inventory)
      expect(banner?.text).toContain(EXPECTED.get(problem) ?? "missing")
      expect(banner?.text).not.toContain("stale")
      expect(banner?.tone).toBe("error")
      expect(inventoryStation(inventory)).toEqual(banner)
      expect(inventorySummary(inventory)).not.toContain("stale")
    }
  })

  it("carries no status code or internal code in a refusal banner", () => {
    for (const problem of MCP_INVENTORY_PROBLEMS) {
      const text = inventoryBanner(parseInventory(unloaded(problem)))?.text ?? ""
      for (const leak of ["401", "403", "_", "persona_not_available"]) expect(text).not.toContain(leak)
    }
  })

  it("shows a loaded policy with no servers with no banner and the empty note", () => {
    const inventory = parseInventory({ ...unloaded(), loaded: true, generation: 3 })
    expect(inventory.plane.kind).toBe("fresh")
    expect(inventoryBanner(inventory)).toBeUndefined()
    expect(inventoryStation(inventory)).toBeUndefined()
    expect(inventorySummary(inventory)).toBe("no servers")
    expect(rootNodes(inventory).map((node) => node.id)).toEqual(["note:empty"])
  })

  it("shows a refusal without claiming no servers are configured", () => {
    const ids = rootNodes(parseInventory(unloaded("access_refused"))).map((node) => node.id)
    expect(ids).toEqual(["banner"])
  })

  it("treats a policy not loaded yet with no problem as pending, not stale", () => {
    const inventory = parseInventory(unloaded())
    expect(inventory.plane.kind).toBe("pending")
    expect(inventoryBanner(inventory)?.text).toContain("not loaded yet")
    expect(inventoryBanner(inventory)?.text).not.toContain("stale")
    expect(inventoryStation(inventory)).toBeUndefined()
  })

  it("keeps a loaded policy fresh after a failed refresh until it passes its ceiling", () => {
    expect(parseInventory(loadedWithGithub({ refreshProblem: "access_refused" })).plane.kind).toBe("fresh")
    const stale = parseInventory(loadedWithGithub({ stale: true, refreshProblem: "access_refused" }))
    expect(stale.plane).toEqual({ kind: "problem", problem: "access_refused" })
    expect(effectiveState(stale, findServer(stale, "github")!)).toBe("stale")
  })

  it("calls only a loaded policy past its ceiling stale", () => {
    const inventory = parseInventory(loadedWithGithub({ stale: true, ageMs: 420_000 }))
    expect(inventory.plane.kind).toBe("stale")
    expect(inventoryBanner(inventory)?.text).toContain("MCP policy stale")
  })

  it("ignores a problem outside the contract", () => {
    expect(parseInventory(unloaded("server_on_fire")).plane.kind).toBe("pending")
  })
})
