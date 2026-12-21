import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
import type { ModelCatalogFilter } from "#lib/model-catalog-utils.ts"

registerSvelteSsr()
const { default: Overview } = await import("./ModelsOverviewCards.svelte")
function overview(types: ModelType[], providers: Array<{ id: string; label: string; count: number }>, filterModelType: ModelCatalogFilter = "all", loading = false) {
  return render(Overview, { props: { loading, catalogChartModels: types.map((modelType) => ({ modelType })), providerBreakdown: providers, filterModelType, handleChartFilter: () => {} } }).body
}

describe("model distribution overview", () => {
  it("shows an empty state without misleading bars or counts", () => {
    const html = overview([], [])
    expect(html).toContain("No models configured yet")
    expect(html).not.toContain("data-distribution-bar")
    expect(html).not.toContain("NaN")
  })
  it("shows a single model as text and counts without charts", () => {
    const html = overview(["llm"], [{ id: "openai", label: "OpenAI", count: 1 }])
    for (const text of ["Types", "Providers", "Chat", "OpenAI", "including disabled models", 'aria-pressed="false"']) expect(html).toContain(text)
    expect(html).not.toContain("data-distribution-bar")
    expect(html).not.toContain("<svg")
  })
  it("uses shares of the entire inventory and exposes the selected type filter", () => {
    const html = overview(["llm", "llm", "llm", "embedding"], [{ id: "openai", label: "OpenAI", count: 3 }, { id: "ollama", label: "Ollama", count: 1 }], "embedding")
    expect(html).toContain("75%")
    expect(html).toContain("25%")
    expect(html).toContain('aria-label="Filter by Chat: 3 models"')
    expect(html).toContain('aria-label="Filter by Embeddings: 1 model"')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain("Clear type filter")
    expect(html.match(/data-distribution-bar=/g)?.length).toBe(4)
  })
  it("distinguishes loading from an empty inventory", () => {
    const html = overview([], [], "all", true)
    expect(html).toContain("Loading distribution")
    expect(html).not.toContain("No models configured yet")
  })
})
