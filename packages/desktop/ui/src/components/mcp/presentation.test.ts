import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { MCP_SERVER_STATES, MCP_SEVERITIES, parseMcpInventory, unreachableMcpInventory } from "./inventory"
import {
  mcpSeverityLabelKey,
  mcpSeverityTone,
  mcpServerRowViews,
  mcpStateHintKey,
  mcpStateIcon,
  mcpStateLabelKey,
  mcpStateTone,
  mcpToneClass,
} from "./presentation"

const inventoryBody = {
  generation: 1,
  policyVersion: "mcp-grant-v1",
  governanceMode: "enforce",
  maxAgeSeconds: 300,
  ageMs: 12,
  stale: false,
  servers: [
    { serverName: "github", status: "connected", toolCount: 3, gateRequirement: "none" },
    { serverName: "jira", status: "needs_authorization", toolCount: 0 },
    { serverName: "context7", status: "disabled", toolCount: 1, gateRequirement: "human_gate" },
  ],
  tools: [
    { wireName: "github__search", serverName: "github", severity: "read", gateRequirement: "none" },
    { wireName: "github__delete_repo", serverName: "github", severity: "destructive", gateRequirement: "none" },
    { wireName: "github__merge_pr", serverName: "github", severity: "forced", gateRequirement: "human_gate" },
    { wireName: "context7__docs", serverName: "context7", severity: "read", gateRequirement: "human_gate" },
  ],
  serversPendingAuthorization: [
    { serverName: "jira", credentialMode: "per_user_oauth", reason: "user_authorization_required" },
  ],
}

describe("mcp state presentation", () => {
  test("every state renders with its own icon, label and hint", () => {
    const icons = MCP_SERVER_STATES.map(mcpStateIcon)
    const labels = MCP_SERVER_STATES.map(mcpStateLabelKey)
    const hints = MCP_SERVER_STATES.map(mcpStateHintKey)

    expect(new Set(icons).size).toBe(MCP_SERVER_STATES.length)
    expect(new Set(labels).size).toBe(MCP_SERVER_STATES.length)
    expect(new Set(hints).size).toBe(MCP_SERVER_STATES.length)
  })

  test("every state label and hint is a real English string", () => {
    const copy = MCP_SERVER_STATES.flatMap((state) => [en[mcpStateLabelKey(state)], en[mcpStateHintKey(state)]])
    for (const value of copy) {
      expect(typeof value).toBe("string")
      expect(value.length).toBeGreaterThan(0)
    }
    expect(new Set(MCP_SERVER_STATES.map((state) => en[mcpStateLabelKey(state)])).size).toBe(MCP_SERVER_STATES.length)
  })

  test("needs authorisation never reads as a server that is down", () => {
    expect(mcpStateIcon("needs_auth")).not.toBe(mcpStateIcon("unavailable"))
    expect(mcpStateTone("needs_auth")).not.toBe(mcpStateTone("unavailable"))
    expect(en[mcpStateLabelKey("needs_auth")]).not.toBe(en[mcpStateLabelKey("unavailable")])
    expect(en[mcpStateHintKey("needs_auth")]).not.toBe(en[mcpStateHintKey("unavailable")])
  })

  test("a stale plane is not dressed as an outage and says local tools keep working", () => {
    expect(en[mcpStateLabelKey("stale")]).not.toBe(en[mcpStateLabelKey("unavailable")])
    expect(en[mcpStateLabelKey("stale")]).not.toBe(en[mcpStateLabelKey("unreachable")])
    expect(en["mcpPanel.banner.stale"].toLowerCase()).toContain("local tools")
    expect(en["mcpPanel.banner.stale.neverLoaded"].toLowerCase()).toContain("local tools")
    expect(en["mcpPanel.banner.unreachable"].toLowerCase()).toContain("local tools")
  })

  test("state tones use the semantic axis rather than the primary", () => {
    expect(mcpStateTone("ready")).toBe("success")
    expect(mcpStateTone("needs_auth")).toBe("warning")
    expect(mcpStateTone("unavailable")).toBe("critical")
    expect(mcpStateTone("withheld")).toBe("muted")
    expect(mcpStateTone("stale")).toBe("critical")
    expect(mcpStateTone("unreachable")).toBe("critical")
  })
})

describe("mcp severity presentation", () => {
  test("every severity renders with its own label", () => {
    const labels = MCP_SEVERITIES.map((severity) => en[mcpSeverityLabelKey(severity)])
    expect(new Set(labels).size).toBe(MCP_SEVERITIES.length)
  })

  test("a destructive tool never reads like a read-only one", () => {
    expect(mcpSeverityTone("read")).toBe("muted")
    expect(mcpSeverityTone("destructive")).toBe("critical")
    expect(mcpSeverityTone("forced")).toBe("warning")
    expect(mcpSeverityTone("unknown")).toBe("warning")
    expect(mcpSeverityTone("read")).not.toBe(mcpSeverityTone("destructive"))
  })
})

describe("mcp tone classes", () => {
  test("tones resolve to semantic tokens and never to a raw colour", () => {
    for (const tone of ["success", "warning", "critical", "muted"] as const) {
      const value = mcpToneClass(tone)
      expect(value).not.toContain("#")
      expect(value).not.toContain("rgb")
      expect(value).toMatch(/^text-[a-z-]+$/)
    }
  })

  test("each tone is visually distinct", () => {
    const classes = (["success", "warning", "critical", "muted"] as const).map(mcpToneClass)
    expect(new Set(classes).size).toBe(4)
  })
})

describe("mcp server rows", () => {
  test("each server carries its state, measurement and tools", () => {
    const rows = mcpServerRowViews(parseMcpInventory(inventoryBody))
    expect(rows.map((row) => row.name)).toEqual(["context7", "github", "jira"])

    const github = rows.find((row) => row.name === "github")
    expect(github).toMatchObject({ state: "ready", tone: "success", toolCount: 3, gate: "not_required" })
    expect(github?.tools.map((tool) => tool.shortName)).toEqual(["delete_repo", "merge_pr", "search"])
    expect(github?.tools.map((tool) => tool.severity)).toEqual(["destructive", "forced", "read"])
    expect(github?.tools.find((tool) => tool.shortName === "merge_pr")?.gate).toBe("human")
    expect(github?.tools.find((tool) => tool.shortName === "delete_repo")?.severityTone).toBe("critical")
  })

  test("a server awaiting authorisation is marked authorisable and explains why", () => {
    const rows = mcpServerRowViews(parseMcpInventory(inventoryBody))
    const jira = rows.find((row) => row.name === "jira")
    expect(jira).toMatchObject({ state: "needs_auth", tone: "warning", needsAuthorisation: true })
    expect(jira?.detail).toBeUndefined()
    expect(jira?.pendingLabels).toEqual([
      { key: "mcpPanel.credential.per_user_oauth" },
      { key: "mcpPanel.reason.user_authorization_required" },
    ])
    jira?.pendingLabels.forEach((label) => expect(en[label.key]).not.toContain("_"))

    const github = rows.find((row) => row.name === "github")
    expect(github?.needsAuthorisation).toBe(false)
  })

  test("a stale plane fences every row except the one the developer withheld", () => {
    const rows = mcpServerRowViews(parseMcpInventory({ ...inventoryBody, stale: true, ageMs: 400_000 }))
    expect(rows.find((row) => row.name === "github")?.state).toBe("stale")
    expect(rows.find((row) => row.name === "jira")?.state).toBe("stale")
    expect(rows.find((row) => row.name === "jira")?.needsAuthorisation).toBe(false)
    expect(rows.find((row) => row.name === "context7")?.state).toBe("withheld")
  })

  test("an unreachable plane has no rows to show", () => {
    expect(mcpServerRowViews(unreachableMcpInventory())).toEqual([])
  })
})
