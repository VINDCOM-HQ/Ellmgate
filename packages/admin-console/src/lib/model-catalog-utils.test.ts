import { describe, expect, it } from "bun:test"
import {
  buildModelCatalogBarColumns,
  buildModelCatalogChartSegments,
  buildModelCatalogDisplayColumns,
  buildModelCatalogLinePoints,
  buildModelCatalogPieRings,
  buildModelCatalogSummaryLine,
  chartShortLabel,
  countModelsByCatalogFilter,
  MODEL_CATALOG_CARDS,
  MODEL_TYPE_CHOICES,
  matchesCatalogFilter,
  modelCatalogBarHeightPercent,
  modelCatalogBarSlotClass,
  modelCatalogChartViewLabel,
  modelTypeBadgeVariant,
  modelTypeChoice,
  modelTypeLabel,
} from "./model-catalog-utils"

describe("model catalog utils", () => {
  it("labels known model types", () => {
    expect(modelTypeLabel("llm")).toBe("Chat")
    expect(modelTypeLabel("embedding")).toBe("Embeddings")
  })

  it("offers chat and embeddings as the only model type choices, labelled like the filters", () => {
    expect(MODEL_TYPE_CHOICES.map((choice) => choice.id)).toEqual(["llm", "embedding"])
    const selectable = MODEL_CATALOG_CARDS.filter((card) => card.selectable && card.id !== "all")
    expect(MODEL_TYPE_CHOICES.map((choice) => choice.label)).toEqual(selectable.map((card) => card.label))
  })

  it("explains that a chat model writes replies and every deployment needs one", () => {
    const chat = modelTypeChoice("llm")
    expect(chat?.summary).toContain("Writes replies")
    expect(chat?.usedBy).toContain("Every deployment needs at least one")
  })

  it("explains what an embeddings model does, what uses it and that it never chats", () => {
    const embeddings = modelTypeChoice("embedding")
    expect(embeddings?.summary).toContain("Turns text into numbers")
    expect(embeddings?.summary).toContain("It never chats")
    expect(embeddings?.usedBy).toContain("Enterprise wiki")
    expect(embeddings?.usedBy).toContain("integration key")
    expect(embeddings?.usedBy).toContain("Agents and the WebUI never use it")
    expect(embeddings?.usedBy).toContain("Most deployments do not need one")
  })

  it("has no choice for model types that cannot be added", () => {
    expect(modelTypeChoice("reranker")).toBeUndefined()
  })

  it("shortens chart labels to their first word", () => {
    expect(chartShortLabel("Chat")).toBe("Chat")
    expect(chartShortLabel("Embeddings")).toBe("Embeddings")
    expect(chartShortLabel("Speech-to-Text")).toBe("STT")
  })

  it("maps model types to badge variants", () => {
    expect(modelTypeBadgeVariant("llm")).toBe("blue")
    expect(modelTypeBadgeVariant("embedding")).toBe("cyan")
    expect(modelTypeBadgeVariant("reranker")).toBe("green")
  })

  it("filters models by catalog card selection", () => {
    expect(matchesCatalogFilter("llm", "all")).toBe(true)
    expect(matchesCatalogFilter("embedding", "embedding")).toBe(true)
    expect(matchesCatalogFilter("embedding", "llm")).toBe(false)
  })

  it("counts models per catalog card", () => {
    const counts = countModelsByCatalogFilter([{ modelType: "llm" }, { modelType: "llm" }, { modelType: "embedding" }])
    expect(counts.all).toBe(3)
    expect(counts.llm).toBe(2)
    expect(counts.embedding).toBe(1)
    expect(counts.reranker).toBe(0)
  })

  it("builds chart segments with share percentages", () => {
    const segments = buildModelCatalogChartSegments([
      { modelType: "llm" },
      { modelType: "llm" },
      { modelType: "embedding" },
    ])
    const llm = segments.find((segment) => segment.id === "llm")
    const embedding = segments.find((segment) => segment.id === "embedding")
    expect(llm?.count).toBe(2)
    expect(llm?.sharePercent).toBe(67)
    expect(embedding?.count).toBe(1)
    expect(embedding?.sharePercent).toBe(33)
    expect(llm?.colorClass).toBe("bg-[var(--chart-1)]")
  })

  it("builds bar columns with relative heights", () => {
    expect(modelCatalogBarHeightPercent(4, 4)).toBe(100)
    expect(modelCatalogBarHeightPercent(2, 4)).toBe(50)
    expect(modelCatalogBarHeightPercent(1, 100)).toBe(2)
    expect(modelCatalogBarHeightPercent(0, 4)).toBe(0)
  })

  it("shows selectable types even when count is zero", () => {
    const columns = buildModelCatalogBarColumns(buildModelCatalogChartSegments([{ modelType: "llm" }]))
    expect(columns.some((column) => column.id === "embedding")).toBe(true)
  })

  it("builds summary lines for overview and filtered states", () => {
    const segments = buildModelCatalogChartSegments([
      { modelType: "llm" },
      { modelType: "llm" },
      { modelType: "embedding" },
    ])
    expect(buildModelCatalogSummaryLine(segments, 3, "all")).toContain("3 models configured")
    expect(buildModelCatalogSummaryLine(segments, 3, "llm")).toContain("Filtered to Chat")
  })

  it("uses wider fixed slots for small column counts", () => {
    expect(modelCatalogBarSlotClass(2)).toBe("w-14")
    expect(modelCatalogBarSlotClass(9)).toBe("w-9")
    expect(modelCatalogBarSlotClass(10)).toBe("w-7")
  })

  it("prepends a total column to display columns", () => {
    const segments = buildModelCatalogChartSegments([{ modelType: "llm" }, { modelType: "embedding" }])
    const columns = buildModelCatalogDisplayColumns(segments, 2, "active-only")
    expect(columns[0]?.id).toBe("all")
    expect(columns[0]?.isTotal).toBe(true)
    expect(columns[0]?.count).toBe(2)
    expect(columns).toHaveLength(3)
  })

  it("includes selectable empty types in all-types view", () => {
    const segments = buildModelCatalogChartSegments([{ modelType: "llm" }])
    const columns = buildModelCatalogDisplayColumns(segments, 1, "all-types")
    expect(columns.some((column) => column.id === "embedding")).toBe(true)
    expect(columns[0]?.id).toBe("all")
  })

  it("builds line points across total and type columns", () => {
    const segments = buildModelCatalogChartSegments([{ modelType: "llm" }, { modelType: "llm" }])
    const columns = buildModelCatalogDisplayColumns(segments, 2, "active-only")
    const points = buildModelCatalogLinePoints(columns, 2)
    expect(points).toHaveLength(2)
    expect(points[0]?.columnId).toBe("all")
    expect(points[0]?.count).toBe(2)
    expect(points[1]?.columnId).toBe("llm")
  })

  it("builds concentric pie rings for active types only", () => {
    const segments = buildModelCatalogChartSegments([{ modelType: "llm" }, { modelType: "embedding" }])
    const rings = buildModelCatalogPieRings(segments)
    expect(rings).toHaveLength(2)
    expect(rings.every((ring) => ring.fillPath.length > 0 && ring.trackPath.length > 0)).toBe(true)
    expect(rings.every((ring) => ring.innerRadius < ring.outerRadius)).toBe(true)
    expect(rings.reduce((sum, ring) => sum + ring.sharePercent, 0)).toBeCloseTo(100, 0)
    for (let index = 1; index < rings.length; index += 1) {
      expect(rings[index].outerRadius).toBeLessThan(rings[index - 1].innerRadius)
    }
  })

  it("labels chart view modes", () => {
    expect(modelCatalogChartViewLabel("active-only")).toBe("Configured types only")
    expect(modelCatalogChartViewLabel("all-types")).toBe("All supported types")
  })
})
