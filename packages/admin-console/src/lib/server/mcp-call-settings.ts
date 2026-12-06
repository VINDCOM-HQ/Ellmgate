import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { parseMcpAnnotationTrust, type McpAnnotationTrust } from "@vindcom/platform-core/schemas/mcp-tool-severity"

export const MCP_DEFAULT_TIMEOUT_MS = 30_000

export interface McpCallSettingsRow {
  readonly connectTimeoutMs?: unknown
  readonly toolCallTimeoutMs?: unknown
  readonly annotationTrust?: unknown
  readonly capturePayloads?: unknown
}

export interface ResolvedMcpCallSettings {
  readonly connectTimeoutMs: number
  readonly toolCallTimeoutMs: number
  readonly annotationTrust: McpAnnotationTrust
  readonly capturePayloads: boolean
}

export function boundedMcpTimeoutMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return MCP_DEFAULT_TIMEOUT_MS
  const whole = Math.trunc(value)
  return Math.min(GatewayCatalogueApi.MCP_TIMEOUT_MAX_MS, Math.max(GatewayCatalogueApi.MCP_TIMEOUT_MIN_MS, whole))
}

export function resolvedMcpCallSettings(row: McpCallSettingsRow): ResolvedMcpCallSettings {
  return {
    connectTimeoutMs: boundedMcpTimeoutMs(row.connectTimeoutMs),
    toolCallTimeoutMs: boundedMcpTimeoutMs(row.toolCallTimeoutMs),
    annotationTrust: parseMcpAnnotationTrust(row.annotationTrust),
    capturePayloads: row.capturePayloads === true,
  }
}

const CALL_SETTING_FIELDS = ["connectTimeoutMs", "toolCallTimeoutMs", "annotationTrust", "capturePayloads"] as const

type CallSettingField = (typeof CALL_SETTING_FIELDS)[number]

export type McpCallSettingsChange = Partial<Record<CallSettingField, { readonly from: unknown; readonly to: unknown }>>

export function changedMcpCallSettings(
  before: McpCallSettingsRow,
  requested: McpCallSettingsRow,
): McpCallSettingsChange | null {
  const entries = CALL_SETTING_FIELDS.flatMap((field) => {
    const to = requested[field]
    if (to === undefined || to === before[field]) return []
    return [[field, { from: before[field] ?? null, to }] as const]
  })
  return entries.length === 0 ? null : Object.fromEntries(entries)
}

