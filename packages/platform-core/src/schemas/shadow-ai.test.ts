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
