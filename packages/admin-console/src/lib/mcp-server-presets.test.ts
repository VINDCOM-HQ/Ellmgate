import { describe, expect, it } from "bun:test"
import {
  MCP_SERVER_PRESETS,
  emptyMcpServerForm,
  getMcpServerPresetById,
  getMcpServerPresetGroups,
  isMcpServerPresetConfigured,
  presetToMcpServerForm,
} from "./mcp-server-presets"

describe("mcp-server-presets", () => {
  it("lists all popular integration presets", () => {
    expect(MCP_SERVER_PRESETS).toHaveLength(44)
    expect(MCP_SERVER_PRESETS.map((preset) => preset.id)).toContain("asana")
    expect(MCP_SERVER_PRESETS.map((preset) => preset.id)).toContain("zapier")
    expect(MCP_SERVER_PRESETS.map((preset) => preset.id)).toContain("neon")
    expect(MCP_SERVER_PRESETS.map((preset) => preset.id)).toContain("canva")
    expect(MCP_SERVER_PRESETS.map((preset) => preset.id)).toContain("pricepertoken")
  })

  it("is remote-only — local and sse MCP servers were retired", () => {
    for (const preset of MCP_SERVER_PRESETS) {
      expect(preset.defaults.type).toBe("remote")
      expect(preset.typeLabel).toBe("Remote")
    }
    const droppedIds = ["playwright", "postgresql", "git", "discord", "brave", "redis", "qdrant", "shopify"]
    for (const droppedId of droppedIds) {
      expect(MCP_SERVER_PRESETS.map((preset) => preset.id)).not.toContain(droppedId)
    }
  })

  it("groups presets by functional category in display order", () => {
    const groups = getMcpServerPresetGroups()
    expect(groups.map((group) => group.category.id)).toEqual([
      "source-control",
      "work-tracking",
      "knowledge-comms",
      "automation",
      "observability-platform",
      "data-databases",
      "design",
      "developer-tools",
      "business",
    ])
    expect(groups.find((group) => group.category.id === "source-control")?.presets.map((preset) => preset.id)).toEqual([
      "github",
      "gitlab",
      "azuredevops",
      "bitbucket",
      "circleci",
    ])
    expect(groups.find((group) => group.category.id === "work-tracking")?.presets.map((preset) => preset.id)).toEqual([
      "atlassian",
      "linear",
      "asana",
      "monday",
      "clickup",
      "shortcut",
    ])
    expect(groups.find((group) => group.category.id === "automation")?.presets.map((preset) => preset.id)).toEqual([
      "n8n",
      "zapier",
      "make",
    ])
    expect(groups.flatMap((group) => group.presets)).toHaveLength(MCP_SERVER_PRESETS.length)
  })

  it("assigns every preset to a category", () => {
    for (const preset of MCP_SERVER_PRESETS) {
      expect(preset.category.length).toBeGreaterThan(0)
    }
  })

  it("returns empty form defaults", () => {
    expect(emptyMcpServerForm()).toEqual({
      name: "",
      description: "",
      type: "remote",
      command: "",
      args: "",
      envText: "",
      secretsText: "",
      headersText: "",
      url: "",
      enabled: true,
    })
  })

  it("maps github preset to remote copilot MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("github"))
    expect(form.name).toBe("github")
    expect(form.type).toBe("remote")
    expect(form.url).toBe("https://api.githubcopilot.com/mcp/")
    expect(form.headersText).toContain("Authorization: Bearer")
  })

  it("maps asana preset to hosted MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("asana"))
    expect(form.url).toBe("https://mcp.asana.com/v2/mcp")
  })

  it("maps zapier preset to hosted MCP endpoint with bearer header", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("zapier"))
    expect(form.url).toBe("https://mcp.zapier.com/")
    expect(form.headersText).toContain("Authorization: Bearer")
  })

  it("maps make preset to hosted MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("make"))
    expect(form.url).toBe("https://mcp.make.com")
  })

  it("maps neon preset to hosted MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("neon"))
    expect(form.url).toBe("https://mcp.neon.tech/mcp")
  })

  it("maps mongodb preset to Atlas Managed hosted MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("mongodb"))
    expect(form.type).toBe("remote")
    expect(form.url).toBe("https://mcp.mongodb.com")
  })

  it("maps canva preset to hosted MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("canva"))
    expect(form.url).toBe("https://mcp.canva.com/mcp")
  })

  it("maps pricepertoken preset to hosted MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("pricepertoken"))
    expect(form.name).toBe("pricepertoken")
    expect(form.type).toBe("remote")
    expect(form.url).toBe("https://api.pricepertoken.com/mcp/mcp")
  })

  it("maps hubspot preset to hosted MCP endpoint", () => {
    const form = presetToMcpServerForm(getMcpServerPresetById("hubspot"))
    expect(form.type).toBe("remote")
    expect(form.url).toBe("https://mcp.hubspot.com")
  })

  it("maps atlassian and bitbucket presets to the current v2 Rovo MCP endpoint", () => {
    const atlassian = presetToMcpServerForm(getMcpServerPresetById("atlassian"))
    const bitbucket = presetToMcpServerForm(getMcpServerPresetById("bitbucket"))
    expect(atlassian.url).toBe("https://mcp.atlassian.com/v2/mcp")
    expect(bitbucket.url).toBe("https://mcp.atlassian.com/v2/mcp")
  })

  it("maps webflow and square presets to Streamable HTTP endpoints, not the deprecated SSE path", () => {
    const webflow = presetToMcpServerForm(getMcpServerPresetById("webflow"))
    const square = presetToMcpServerForm(getMcpServerPresetById("square"))
    expect(webflow.type).toBe("remote")
    expect(webflow.url).toBe("https://mcp.webflow.com/mcp")
    expect(square.type).toBe("remote")
    expect(square.url).toBe("https://mcp.squareup.com/mcp")
  })

  it("maps the retyped local presets to their first-party hosted MCP endpoints", () => {
    expect(presetToMcpServerForm(getMcpServerPresetById("googleworkspace")).url).toBe(
      "https://drivemcp.googleapis.com/mcp/v1",
    )
    expect(presetToMcpServerForm(getMcpServerPresetById("microsoftteams")).url).toBe(
      "https://workiq.svc.cloud.microsoft/mcp",
    )
    expect(presetToMcpServerForm(getMcpServerPresetById("grafana")).url).toBe("https://mcp.grafana.com/mcp")
    expect(presetToMcpServerForm(getMcpServerPresetById("tavily")).url).toBe("https://mcp.tavily.com/mcp")
    expect(presetToMcpServerForm(getMcpServerPresetById("semgrep")).url).toBe("https://mcp.semgrep.ai/mcp")
    expect(presetToMcpServerForm(getMcpServerPresetById("salesforce")).url).toBe(
      "https://api.salesforce.com/platform/mcp/v1/platform/<server>",
    )
    expect(presetToMcpServerForm(getMcpServerPresetById("elasticsearch")).url).toBe(
      "https://your-kibana.example.com/api/agent_builder/mcp",
    )
    expect(presetToMcpServerForm(getMcpServerPresetById("airtable")).url).toBe("https://mcp.airtable.com/mcp")
    expect(presetToMcpServerForm(getMcpServerPresetById("circleci")).url).toBe("https://mcp.circleci.com/v1/mcp")
  })

  it("detects configured preset by server name", () => {
    const preset = getMcpServerPresetById("github")
    expect(isMcpServerPresetConfigured(preset, ["github", "postgres"])).toBe(true)
    expect(isMcpServerPresetConfigured(preset, ["GitHub"])).toBe(true)
    expect(isMcpServerPresetConfigured(preset, ["jira"])).toBe(false)
  })

  it("throws for unknown preset id", () => {
    expect(() => getMcpServerPresetById("unknown" as "github")).toThrow("Unknown MCP server preset")
  })
})
