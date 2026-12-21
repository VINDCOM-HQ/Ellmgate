import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import type { LlmConfig } from "./models-form-utils"

registerSvelteSsr()
const { default: Table } = await import("./ConfiguredModelsTable.svelte")
const model: LlmConfig = { id: "fixture", modelId: "report-model", providerId: "openai", modelType: "llm", enabled: true, providerConfig: { hasApiKey: true }, allowedRoleIds: ["reader"], pricing: null, modelOptions: { reasoning: true }, effectivePricing: { source: "models_dev", rates: { inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 1, cacheWritePerMillion: 2 } } }
function table(canManage: boolean, pausedIds: ReadonlySet<string> = new Set(), pausedLimit: number | null = null) {
  return render(Table, { props: { loading: false, models: [model], filteredModels: [model], deleteConfirmId: null, pendingModelId: null, canManage, formatRoleNames: () => "Reporting", handleToggle: async () => {}, pausedIds, pausedLimit } }).body
}
describe("configured model listing", () => {
  it("keeps status, access, pricing and accessible editing actions together", () => {
    const html = table(true)
    for (const label of ["report-model", "Reporting", "API key configured", "USD / 1M tokens", "1 configured options", "models/fixture", 'aria-label="Edit report-model"', 'aria-label="Disable report-model"', 'aria-label="Delete report-model"']) expect(html).toContain(label)
  })
  it("keeps configuration visible without offering mutations to a reader", () => {
    const html = table(false)
    expect(html).toContain("report-model")
    expect(html).toContain("Read only")
    expect(html).not.toContain('href="/models/fixture"')
    expect(html).not.toContain('aria-label="Delete report-model"')
    expect(html).not.toContain('aria-label="Disable report-model"')
  })
  it("marks a model paused by the Community limit and keeps it editable and deletable", () => {
    const html = table(true, new Set(["fixture"]), 3)
    expect(html).toContain("Over the Community limit of 3 models")
    expect(html).toContain('aria-label="Edit report-model"')
    expect(html).toContain('aria-label="Delete report-model"')
    expect(table(true)).not.toContain("Community limit")
  })
})
