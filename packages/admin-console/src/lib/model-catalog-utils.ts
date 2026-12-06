import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
import { buildConcentricRingLayouts, type DashboardUsageChartType } from "./utils/usage-chart"
import { EMBEDDING_ADMIN_PROVIDERS } from "./embedding-model-utils"

export type ModelCatalogChartType = DashboardUsageChartType

export type ModelCatalogChartView = "all-types" | "active-only"

export type ModelCatalogFilter = "all" | ModelType

export type ModelCatalogCard = {
  id: ModelCatalogFilter
  label: string
  description: string
  selectable: boolean
}

export const MODEL_CATALOG_CARDS: readonly ModelCatalogCard[] = [
  {
    id: "all",
    label: "All Models",
    description: "Every configured model across all task types.",
    selectable: true,
  },
  {
    id: "llm",
    label: "LLM / Chat",
    description: "Agent reasoning, tool use, and chat completion.",
    selectable: true,
  },
  {
    id: "embedding",
    label: "Embedding",
    description: "Vector search, RAG indexing, and semantic similarity.",
    selectable: true,
  },
  {
    id: "reranker",
    label: "Reranker",
    description: "Re-rank retrieved documents for higher RAG precision.",
    selectable: false,
  },
  {
    id: "moderation",
    label: "Moderation",
    description: "Safety classification for user-generated content.",
    selectable: false,
  },
  {
    id: "stt",
    label: "Speech-to-Text",
    description: "Transcription and captioning from audio input.",
    selectable: false,
  },
  {
    id: "tts",
    label: "Text-to-Speech",
    description: "Natural-sounding spoken output from text.",
    selectable: false,
  },
  {
    id: "realtime-speech",
    label: "Realtime Voice",
    description: "Low-latency speech-to-speech voice agents.",
    selectable: false,
  },
  {
    id: "image-generation",
    label: "Image Generation",
    description: "Create and edit images from text prompts.",
    selectable: false,
  },
  {
    id: "video-generation",
    label: "Video Generation",
    description: "Generate video from text or image prompts.",
    selectable: false,
  },
] as const

const EMBEDDING_PROVIDER_SET = new Set<string>(EMBEDDING_ADMIN_PROVIDERS)

export function isEmbeddingCatalogProvider(providerId: string): boolean {
  return EMBEDDING_PROVIDER_SET.has(providerId)
}

export function modelTypeLabel(modelType: ModelType): string {
  const card = MODEL_CATALOG_CARDS.find((entry) => entry.id === modelType)
  return card?.label ?? modelType
}

export function modelTypeBadgeVariant(modelType: ModelType): "blue" | "purple" | "green" | "amber" | "gray" {
  if (modelType === "llm") return "blue"
  if (modelType === "embedding") return "purple"
  if (modelType === "reranker") return "green"
  if (modelType === "moderation") return "amber"
  return "gray"
}

export function modelTypeChartColor(modelType: ModelType | "all"): string {
  if (modelType === "all") return "#64748b"
  if (modelType === "llm") return "#3b82f6"
  if (modelType === "embedding") return "#21b6c7"
  if (modelType === "reranker") return "#22c55e"
  if (modelType === "moderation") return "#f59e0b"
  if (modelType === "stt") return "#06b6d4"
  if (modelType === "tts") return "#14b8a6"
  if (modelType === "realtime-speech") return "#ec4899"
  if (modelType === "image-generation") return "#f97316"
  if (modelType === "video-generation") return "#ef4444"
  return "#94a3b8"
}

export function modelTypeColorClass(modelType: ModelType): string {
  if (modelType === "llm") return "bg-blue-500"
  if (modelType === "embedding") return "bg-cyan-500"
  if (modelType === "reranker") return "bg-green-500"
  if (modelType === "moderation") return "bg-amber-500"
  if (modelType === "stt") return "bg-cyan-500"
  if (modelType === "tts") return "bg-teal-500"
  if (modelType === "realtime-speech") return "bg-pink-500"
  if (modelType === "image-generation") return "bg-orange-500"
  if (modelType === "video-generation") return "bg-red-500"
  return "bg-slate-400"
}

export type ModelCatalogChartSegment = {
  id: ModelCatalogFilter
  label: string
  description: string
  count: number
  sharePercent: number
  color: string
  colorClass: string
  selectable: boolean
}

export function buildModelCatalogChartSegments(
  models: readonly { modelType: ModelType }[],
): ModelCatalogChartSegment[] {
  const counts = countModelsByCatalogFilter(models)
  const total = counts.all
  return MODEL_CATALOG_CARDS.filter((card) => card.id !== "all").map((card) => ({
    id: card.id,
    label: card.label,
    description: card.description,
    count: counts[card.id],
    sharePercent: total === 0 ? 0 : Math.round((counts[card.id] / total) * 100),
    color: modelTypeChartColor(card.id as ModelType),
    colorClass: modelTypeColorClass(card.id as ModelType),
    selectable: card.selectable,
  }))
}

export function buildModelCatalogBarColumns(segments: readonly ModelCatalogChartSegment[]): ModelCatalogChartSegment[] {
  return segments.filter((segment) => segment.count > 0 || segment.selectable)
}

export function modelCatalogBarHeightPercent(count: number, maxCount: number): number {
  if (maxCount <= 0 || count <= 0) return 0
  return Math.max((count / maxCount) * 100, 2)
}

export function buildModelCatalogSummaryLine(
  segments: readonly ModelCatalogChartSegment[],
  totalCount: number,
  selectedFilter: ModelCatalogFilter,
): string {
  if (totalCount === 0) return "No models configured yet"
  const activeTypes = segments.filter((segment) => segment.count > 0)
  const parts = activeTypes.map((segment) => `${chartShortLabel(segment.label)}: ${segment.count.toLocaleString()}`)
  if (selectedFilter !== "all") {
    const selected = segments.find((segment) => segment.id === selectedFilter)
    if (selected) {
      return `Filtered to ${selected.label} · ${selected.count.toLocaleString()} model${selected.count === 1 ? "" : "s"}`
    }
  }
  return `${totalCount.toLocaleString()} model${totalCount === 1 ? "" : "s"} configured · ${parts.join(" · ")}`
}

export function chartShortLabel(label: string): string {
  if (label === "LLM / Chat") return "LLM"
  if (label === "Speech-to-Text") return "STT"
  if (label === "Text-to-Speech") return "TTS"
  if (label === "Realtime Voice") return "Voice"
  if (label === "Image Generation") return "Image"
  if (label === "Video Generation") return "Video"
  return label.split(" ")[0] ?? label
}

export function modelCatalogBarSlotClass(columnCount: number): string {
  if (columnCount <= 3) return "w-14"
  if (columnCount <= 5) return "w-11"
  if (columnCount <= 9) return "w-9"
  return "w-7"
}

export type ModelCatalogDisplayColumn = ModelCatalogChartSegment & {
  isTotal: boolean
}

export function buildModelCatalogTotalColumn(totalCount: number): ModelCatalogDisplayColumn {
  return {
    id: "all",
    label: "Total",
    description: "All configured models across every type.",
    count: totalCount,
    sharePercent: 100,
    color: modelTypeChartColor("all"),
    colorClass: "bg-slate-400",
    selectable: true,
    isTotal: true,
  }
}

export function filterModelCatalogTypeColumns(
  segments: readonly ModelCatalogChartSegment[],
  view: ModelCatalogChartView,
): ModelCatalogChartSegment[] {
  if (view === "active-only") {
    return segments.filter((segment) => segment.count > 0)
  }
  return buildModelCatalogBarColumns(segments)
}

export function buildModelCatalogDisplayColumns(
  segments: readonly ModelCatalogChartSegment[],
  totalCount: number,
  view: ModelCatalogChartView,
): ModelCatalogDisplayColumn[] {
  const typeColumns = filterModelCatalogTypeColumns(segments, view).map((segment) => ({
    ...segment,
    isTotal: false,
  }))
  return [buildModelCatalogTotalColumn(totalCount), ...typeColumns]
}

export type ModelCatalogLinePoint = {
  index: number
  columnId: ModelCatalogFilter
  label: string
  count: number
  xPercent: number
  yPercent: number
}

export function buildModelCatalogLinePoints(
  columns: readonly ModelCatalogDisplayColumn[],
  maxCount: number,
): ModelCatalogLinePoint[] {
  if (columns.length === 0) return []
  const lastIndex = Math.max(columns.length - 1, 1)
  return columns.map((column, index) => {
    const yPercent = maxCount > 0 ? 100 - (column.count / maxCount) * 80 - 10 : 90
    return {
      index,
      columnId: column.id,
      label: column.isTotal ? "Total" : chartShortLabel(column.label),
      count: column.count,
      xPercent: columns.length <= 1 ? 50 : (index / lastIndex) * 100,
      yPercent,
    }
  })
}

export type ModelCatalogPieRing = ModelCatalogChartSegment & {
  sharePercent: number
  innerRadius: number
  outerRadius: number
  fillPath: string
  trackPath: string
}

export function buildModelCatalogPieRings(segments: readonly ModelCatalogChartSegment[]): ModelCatalogPieRing[] {
  const active = segments.filter((segment) => segment.count > 0)
  const rings = buildConcentricRingLayouts(
    active.map((segment) => ({
      key: segment.id,
      label: segment.label,
      value: segment.count,
      colorClass: segment.colorClass,
      strokeColor: segment.color,
    })),
  )
  return rings.flatMap((ring) => {
    const segment = active.find((entry) => entry.id === ring.key)
    if (!segment) return []
    return [
      {
        ...segment,
        sharePercent: ring.sharePercent,
        innerRadius: ring.innerRadius,
        outerRadius: ring.outerRadius,
        fillPath: ring.fillPath,
        trackPath: ring.trackPath,
      },
    ]
  })
}

export function modelCatalogChartViewLabel(view: ModelCatalogChartView): string {
  if (view === "active-only") return "Configured types only"
  return "All supported types"
}

export function matchesCatalogFilter(modelType: ModelType, filter: ModelCatalogFilter): boolean {
  if (filter === "all") return true
  return modelType === filter
}

export function countModelsByCatalogFilter(
  models: readonly { modelType: ModelType }[],
): Record<ModelCatalogFilter, number> {
  const counts = Object.fromEntries(MODEL_CATALOG_CARDS.map((card) => [card.id, 0])) as Record<
    ModelCatalogFilter,
    number
  >
  counts.all = models.length
  for (const model of models) {
    const card = MODEL_CATALOG_CARDS.find((entry) => entry.id === model.modelType)
    if (card) counts[card.id] += 1
  }
  return counts
}
