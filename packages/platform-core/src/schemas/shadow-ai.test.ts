import { describe, expect, it } from "bun:test"
import { ShadowAi } from "./shadow-ai"

const finding = {
  componentId: "ide.github.copilot",
  catalogueId: "ide.github.copilot",
  name: "GitHub Copilot",
  vendor: "GitHub",
  source: "ide_extension",
  version: "1.250.0",
  firstSeenAt: "2026-11-19T00:00:00Z",
}

const modelFinding = {
  componentId: "model.ollama.models/llama3.2:3b",
  catalogueId: "model.ollama.models",
  name: "llama3.2:3b",
  vendor: "Ollama",
  source: "model_file",
  firstSeenAt: "2026-11-19T00:00:00Z",
  model: {
    format: "gguf",
    sizeBytes: 2_019_377_376,
    sha256: "a".repeat(64),
    quantisation: "Q4_K_M",
    licence: "llama3.2",
    architecture: "llama",
    parameters: "3.2B",
  },
}

const report = {
  schemaVersion: 2,
  catalogueVersion: "2026.11.1",
  inventory: "full",
  hostname: "dev-laptop-01",
  platform: "linux",
  scannedAt: "2026-11-19T00:00:00Z",
  sources: ["ide_extension", "model_file"],
  truncated: false,
  findings: [finding, modelFinding],
}

describe("ShadowAi ingest wire", () => {
  it("accepts a full inventory with only the known keys", () => {
    expect(ShadowAi.Report.safeParse(report).success).toBe(true)
  })

  it("refuses control and bidirectional characters in the hostname and a finding's vendor", () => {
    for (const hostname of ["dev\u0000box", "dev\u202ebox", "dev\nbox"]) {
      expect(ShadowAi.Report.safeParse({ ...report, hostname }).success).toBe(false)
    }
    const [first] = report.findings
    expect(ShadowAi.Report.safeParse({ ...report, findings: [{ ...first, vendor: "Acme\u2066" }] }).success).toBe(false)
    expect(ShadowAi.Report.safeParse({ ...report, hostname: "dev-laptop.example.test" }).success).toBe(true)
  })

  it("refuses the retired first version of the report", () => {
    expect(
      ShadowAi.Report.safeParse({
        hostname: "dev",
        findings: [],
        scannedAt: "2026-11-19T00:00:00Z",
        platform: "linux",
      }).success,
    ).toBe(false)
  })

  it("rejects an unknown key on the report, a finding or the model details", () => {
    expect(ShadowAi.Report.safeParse({ ...report, uploadedBy: "someone" }).success).toBe(false)
    expect(ShadowAi.Finding.safeParse({ ...finding, path: "C:/Users/someone" }).success).toBe(false)
    expect(ShadowAi.Finding.safeParse({ ...modelFinding, model: { ...modelFinding.model, prompt: "x" } }).success).toBe(
      false,
    )
  })

  it("rejects a finding from a source the report did not scan", () => {
    expect(ShadowAi.Report.safeParse({ ...report, sources: ["ide_extension"] }).success).toBe(false)
  })

  it("rejects the same component twice in one report", () => {
    expect(ShadowAi.Report.safeParse({ ...report, findings: [finding, finding] }).success).toBe(false)
  })

  it("rejects a component id that does not start with its catalogue id", () => {
    expect(ShadowAi.Finding.safeParse({ ...finding, componentId: "ide.other.thing" }).success).toBe(true)
    expect(
      ShadowAi.Report.safeParse({ ...report, findings: [{ ...finding, componentId: "ide.other.thing" }] }).success,
    ).toBe(false)
  })

  it("accepts findings from the agent, MCP, plugin and key sources and from organisation entries", () => {
    const agent = {
      ...finding,
      componentId: "agent.anthropic.claude-code",
      catalogueId: "agent.anthropic.claude-code",
      source: "ai_agent",
    }
    const custom = {
      ...finding,
      componentId: "custom.mcp.acme.internal-tools",
      catalogueId: "custom.mcp.acme.internal-tools",
      source: "mcp_server",
    }
    const unclassified = {
      ...finding,
      componentId: "mcp.unclassified.server/npm:@acme--docs-mcp",
      catalogueId: "mcp.unclassified.server",
      name: "@acme/docs-mcp",
      vendor: "Unclassified",
      source: "mcp_server",
    }
    for (const item of [agent, custom, unclassified]) expect(ShadowAi.Finding.safeParse(item).success).toBe(true)
    expect(
      ShadowAi.Report.safeParse({
        ...report,
        sources: ["ai_agent", "mcp_server"],
        findings: [agent, custom, unclassified],
      }).success,
    ).toBe(true)
    expect(ShadowAi.Finding.safeParse({ ...agent, componentId: "custom.custom.agent.a.b" }).success).toBe(false)
  })

  it("accepts a key finding with a bounded count and an unclassified plugin finding", () => {
    const key = {
      ...finding,
      componentId: "key.openai.api",
      catalogueId: "key.openai.api",
      name: "OpenAI API key",
      vendor: "OpenAI",
      source: "api_key",
      count: 2,
    }
    const plugin = {
      ...finding,
      componentId: "plugin.unclassified.skill/claude-code:deploy-helper",
      catalogueId: "plugin.unclassified.skill",
      name: "deploy-helper (Claude Code skill)",
      vendor: "Unclassified",
      source: "agent_plugin",
    }
    expect(ShadowAi.Finding.safeParse(key).success).toBe(true)
    expect(ShadowAi.Finding.safeParse(plugin).success).toBe(true)
    expect(ShadowAi.Finding.safeParse({ ...key, count: 0 }).success).toBe(false)
    expect(ShadowAi.Finding.safeParse({ ...key, count: 1.5 }).success).toBe(false)
    expect(ShadowAi.Finding.safeParse({ ...key, count: ShadowAi.MAX_COUNT + 1 }).success).toBe(false)
  })

  it("accepts a model server finding that says whether it listens on the network", () => {
    const server = {
      ...finding,
      componentId: "server.unclassified.openai-compatible/port-8000",
      catalogueId: "server.unclassified.openai-compatible",
      name: "OpenAI-compatible server on port 8000",
      vendor: "Unclassified",
      source: "local_model_server",
      exposure: "network",
    }
    expect(ShadowAi.Finding.safeParse(server).success).toBe(true)
    expect(ShadowAi.Finding.safeParse({ ...server, exposure: "loopback" }).success).toBe(true)
    expect(ShadowAi.Finding.safeParse({ ...server, exposure: "public" }).success).toBe(false)
  })

  it("accepts an AI agent finding with its posture and account type", () => {
    const agent = {
      ...finding,
      componentId: "agent.anthropic.claude-code",
      catalogueId: "agent.anthropic.claude-code",
      name: "Claude Code",
      vendor: "Anthropic",
      source: "ai_agent",
      posture: { bypass: "default", routing: "vendor" },
      account: "personal",
    }
    expect(ShadowAi.Finding.safeParse(agent).success).toBe(true)
    expect(ShadowAi.Finding.safeParse({ ...agent, posture: { bypass: "blocked" } }).success).toBe(true)
    expect(
      ShadowAi.Finding.safeParse({ ...agent, posture: { bypass: "unknown", routing: "unknown" }, account: "unknown" })
        .success,
    ).toBe(true)
    expect(ShadowAi.Finding.safeParse({ ...agent, posture: { routing: "ellmgate" }, account: "work" }).success).toBe(
      true,
    )
    for (const bad of [
      { ...agent, posture: {} },
      { ...agent, posture: { bypass: "off" } },
      { ...agent, posture: { routing: "direct" } },
      { ...agent, posture: { bypass: "allowed", email: "x" } },
      { ...agent, account: "guest" },
    ])
      expect(ShadowAi.Finding.safeParse(bad).success).toBe(false)
    expect(ShadowAi.Report.safeParse({ ...report, sources: ["ai_agent"], findings: [agent] }).success).toBe(true)
  })

  it("rejects posture or an account type on a finding that is not an AI agent", () => {
    for (const extra of [{ posture: { bypass: "allowed" } }, { account: "work" }])
      expect(ShadowAi.Report.safeParse({ ...report, findings: [{ ...finding, ...extra }, modelFinding] }).success).toBe(
        false,
      )
  })

  it("rejects names with invisible or direction-changing characters", () => {
    for (const hidden of ["\u200b", "\u200e", "\u202e", "\u2066", "\ufeff"]) {
      expect(ShadowAi.Finding.safeParse({ ...finding, name: `safe${hidden}name` }).success).toBe(false)
    }
  })

  it("rejects names that carry a path separator, so no folder names can be reported", () => {
    expect(ShadowAi.Finding.safeParse({ ...modelFinding, name: "Users/alice/secret.gguf" }).success).toBe(false)
    expect(ShadowAi.Finding.safeParse({ ...modelFinding, name: "C:\\Users\\alice" }).success).toBe(false)
  })

  it("accepts an organisation and repository model id", () => {
    expect(ShadowAi.Finding.safeParse({ ...modelFinding, name: "TheBloke/Llama-2-7B-GGUF" }).success).toBe(true)
  })

  it("accepts an SDK finding with its package name for the package URL", () => {
    const sdk = {
      ...finding,
      componentId: "sdk.anthropic.sdk/npm",
      catalogueId: "sdk.anthropic.sdk",
      source: "sdk_package",
      ecosystem: "npm",
      package: "@anthropic-ai/sdk",
    }
    expect(ShadowAi.Finding.safeParse(sdk).success).toBe(true)
    expect(ShadowAi.Finding.safeParse({ ...sdk, package: "../../etc" }).success).toBe(false)
  })

  it("accepts only a lowercase SHA-256 digest", () => {
    const bad = { ...modelFinding, model: { ...modelFinding.model, sha256: "A".repeat(64) } }
    expect(ShadowAi.Finding.safeParse(bad).success).toBe(false)
  })

  it("caps the findings and the models one server lists", () => {
    const many = Array.from({ length: ShadowAi.MAX_FINDINGS + 1 }, (_, index) => ({
      ...finding,
      componentId: `ide.github.copilot/${index}`,
    }))
    expect(ShadowAi.Report.safeParse({ ...report, findings: many }).success).toBe(false)
    const served = Array.from({ length: ShadowAi.MAX_SERVED_MODELS + 1 }, (_, index) => ({ name: `m${index}` }))
    expect(
      ShadowAi.Finding.safeParse({
        ...finding,
        componentId: "server.ollama.api",
        catalogueId: "server.ollama.api",
        source: "local_model_server",
        served,
      }).success,
    ).toBe(false)
  })
})
