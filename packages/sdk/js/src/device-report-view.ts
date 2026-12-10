import { zDeviceReport } from "./generated/zod.gen.js"
import { plainRefusalText } from "./refusal-text.js"
import { timestampMillis } from "./timestamp.js"

export const SHADOW_AI_REPORT_KIND = "shadow_ai_inventory"
export const DEVICE_REPORT_NAME_LIMIT = 96
const MAX_PRODUCTS = 500
const SERVES_DETAIL = "serves"

export const SHADOW_AI_SOURCES = [
  "installed_app",
  "cli_tool",
  "local_model_server",
  "ide_extension",
  "browser_extension",
  "model_file",
  "sdk_package",
  "ai_agent",
  "mcp_server",
  "agent_plugin",
  "api_key",
] as const
export type ShadowAiSource = (typeof SHADOW_AI_SOURCES)[number]

export type DeviceReportSource =
  | { readonly kind: "known"; readonly source: ShadowAiSource }
  | { readonly kind: "other"; readonly text: string }

export type ShadowAiProductView = {
  readonly name: string
  readonly source: DeviceReportSource
  readonly serves: readonly string[]
}

export type ShadowAiReportView = {
  readonly status: "sent" | "pending" | "refused"
  readonly scannedAt: number
  readonly sentAt: number | undefined
  readonly truncated: boolean
  readonly sources: readonly DeviceReportSource[]
  readonly products: readonly ShadowAiProductView[]
}

const KNOWN: ReadonlySet<string> = new Set(SHADOW_AI_SOURCES)

function isKnown(category: string): category is ShadowAiSource {
  return KNOWN.has(category)
}

function plainName(raw: string): string | undefined {
  return plainRefusalText(raw, DEVICE_REPORT_NAME_LIMIT)
}

function sourceOf(category: string): DeviceReportSource | undefined {
  if (isKnown(category)) return { kind: "known", source: category }
  const text = plainName(category)
  return text ? { kind: "other", text } : undefined
}

function sourceKey(source: DeviceReportSource): string {
  return source.kind === "known" ? source.source : `other:${source.text}`
}

function uniqueSources(sources: readonly DeviceReportSource[]): DeviceReportSource[] {
  const seen = new Set<string>()
  return sources.filter((source) => {
    const key = sourceKey(source)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function shadowAiReportView(reports: unknown): ShadowAiReportView | undefined {
  if (!Array.isArray(reports)) return undefined
  const report = reports
    .map((candidate) => zDeviceReport.safeParse(candidate))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
    .find((candidate) => candidate.kind === SHADOW_AI_REPORT_KIND)
  if (!report) return undefined
  const products = report.items.slice(0, MAX_PRODUCTS).flatMap((item): ShadowAiProductView[] => {
    const name = plainName(item.name)
    const source = sourceOf(item.category)
    if (!name || !source) return []
    const serves = (item.details ?? [])
      .filter((detail) => detail.name === SERVES_DETAIL)
      .flatMap((detail) => plainName(detail.value) ?? [])
    return [{ name, source, serves }]
  })
  return {
    status: report.status,
    scannedAt: timestampMillis(report.generatedAt),
    sentAt: report.status === "sent" && report.sentAt ? timestampMillis(report.sentAt) : undefined,
    truncated: report.truncated,
    sources: uniqueSources(report.items.flatMap((item) => sourceOf(item.category) ?? [])),
    products,
  }
}
