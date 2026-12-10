import { describe, expect, it } from "bun:test"
import { SHADOW_AI_REPORT_KIND, shadowAiReportView } from "./device-report-view.js"

const report = {
  kind: SHADOW_AI_REPORT_KIND,
  status: "sent",
  generatedAt: "2026-11-28T08:00:00.000Z",
  sentAt: "2026-11-28T08:01:00.000Z",
  truncated: false,
  items: [
    {
      id: "server.ollama.api",
      name: "Ollama server",
      category: "local_model_server",
      vendor: "Ollama",
      version: "0.12.6",
      details: [
        { name: "serves", value: "llama3.2:3b" },
        { name: "sha256", value: "a".repeat(64) },
      ],
    },
    { id: "cli.ollama.ollama", name: "Ollama CLI", category: "cli_tool" },
    { id: "server.x.y", name: "Second server", category: "local_model_server" },
  ],
}

describe("shadowAiReportView", () => {
  it("shows nothing without a Shadow AI report, as from a Community engine", () => {
    expect(shadowAiReportView([])).toBeUndefined()
    expect(shadowAiReportView(undefined)).toBeUndefined()
    expect(shadowAiReportView([{ ...report, kind: "other" }])).toBeUndefined()
  })

  it("reports when the device was scanned, whether it was sent, and where items were found", () => {
    const view = shadowAiReportView([report])
    expect(view?.status).toBe("sent")
    expect(view?.scannedAt).toBe(Date.parse("2026-11-28T08:00:00.000Z"))
    expect(view?.sentAt).toBe(Date.parse("2026-11-28T08:01:00.000Z"))
    expect(view?.sources).toEqual([
      { kind: "known", source: "local_model_server" },
      { kind: "known", source: "cli_tool" },
    ])
  })

  it("knows the agent, MCP, plugin and key sources", () => {
    const items = ["ai_agent", "mcp_server", "agent_plugin", "api_key"].map((category, index) => ({
      ...report.items[0],
      id: `n${index}`,
      category,
    }))
    expect(shadowAiReportView([{ ...report, items }])?.sources).toEqual([
      { kind: "known", source: "ai_agent" },
      { kind: "known", source: "mcp_server" },
      { kind: "known", source: "agent_plugin" },
      { kind: "known", source: "api_key" },
    ])
  })

  it("has no sent time unless the report was sent", () => {
    expect(shadowAiReportView([{ ...report, status: "pending" }])?.sentAt).toBeUndefined()
    expect(shadowAiReportView([{ ...report, status: "refused" }])?.status).toBe("refused")
  })

  it("lists products and served models by name only", () => {
    const view = shadowAiReportView([report])
    expect(view?.products).toEqual([
      { name: "Ollama server", source: { kind: "known", source: "local_model_server" }, serves: ["llama3.2:3b"] },
      { name: "Ollama CLI", source: { kind: "known", source: "cli_tool" }, serves: [] },
      { name: "Second server", source: { kind: "known", source: "local_model_server" }, serves: [] },
    ])
    const text = JSON.stringify(view)
    expect(text).not.toContain("a".repeat(64))
    expect(text).not.toContain("0.12.6")
    expect(text).not.toContain("vendor")
  })

  it("strips control characters and terminal sequences from every name", () => {
    const hostile = {
      ...report,
      items: [
        {
          id: "x",
          name: "Evil\u001b]8;;https://x.example\u0007link\u001b[31m\r\nname‮",
          category: "unknown\u001b[2Jsource",
          details: [{ name: "serves", value: "model\u0000\u001b[1mbold" }],
        },
        { id: "y", name: "\u001b[31m\u0007", category: "cli_tool" },
      ],
    }
    const view = shadowAiReportView([hostile])
    expect(view?.products).toEqual([
      { name: "Evillink name", source: { kind: "other", text: "unknownsource" }, serves: ["model bold"] },
    ])
    expect(JSON.stringify(view)).not.toMatch(/\\u00[01][0-9a-f]|\\u202e/i)
  })

  it("ignores a report that does not match the engine contract", () => {
    expect(shadowAiReportView([{ ...report, status: "lost" }])).toBeUndefined()
    expect(shadowAiReportView([{ ...report, generatedAt: "yesterday" }])).toBeUndefined()
  })
})
