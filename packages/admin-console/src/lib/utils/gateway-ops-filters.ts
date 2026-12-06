import {
  GatewayRequestLogErrorClassSchema,
  GatewayRequestLogOutcomeSchema,
  GatewayRequestLogSourceSurfaceSchema,
} from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"

export const GATEWAY_OPS_FILTERS_IMPLEMENTED = [
  "from",
  "to",
  "sourceSurface",
  "provider",
  "model",
  "outcome",
  "errorClass",
  "integrationKeyFingerprint",
  "includeRedactedCounts",
] as const

export const GATEWAY_OPS_FILTERS_DEFERRED = [
  "failoverUsed",
  "cacheStatus",
  "coverageStatus",
  "multiSelect",
  "breakdownLimit",
] as const

export const GATEWAY_OPS_FORBIDDEN_QUERY_KEYS = [
  "tenantId",
  "tenant_id",
  "edition",
  "entitlement",
  "sql",
  "groupBy",
  "select",
  "columns",
  "rawFilter",
  "exportMode",
  "siemMode",
  "longRetention",
  "longRetentionMode",
  "body",
  "prompt",
  "completion",
  "metadata",
  "payload",
  "attachments",
  "toolArgs",
  "integrationKey",
  "fullIntegrationKey",
] as const

export type GatewayOpsFilterKey = (typeof GATEWAY_OPS_FILTERS_IMPLEMENTED)[number]

export type GatewayOpsAppliedFilter = {
  key: GatewayOpsFilterKey
  value: string
  label: string
}

export type GatewayOpsFilterOptions = {
  sourceSurface: readonly string[]
  outcome: readonly string[]
  errorClass: readonly string[]
  provider: string[]
  model: string[]
  integrationKeyFingerprint: string[]
}

const PAGE_ROUTE = "/gateway-ops" as const
const BREAKDOWN_KEY_MAX_CHARS = 96 as const
const FINGERPRINT_FILTER_MAX_CHARS = 128 as const

const FILTER_LABELS: Record<GatewayOpsFilterKey, string> = {
  from: "From",
  to: "To",
  sourceSurface: "Source",
  provider: "Provider",
  model: "Model",
  outcome: "Outcome",
  errorClass: "Error class",
  integrationKeyFingerprint: "Fingerprint",
  includeRedactedCounts: "Redacted counts",
}

type BreakdownRow = { key: string; count: number }

export function sanitizeFilterOptionKey(key: string | undefined): string {
  if (!key || key.trim().length === 0) return "unknown"
  const trimmed = key.trim()
  if (/^igk_[A-Za-z0-9]{20,}/.test(trimmed)) return "redacted"
  if (/^sk-[A-Za-z0-9_-]{8,}/.test(trimmed)) return "redacted"
  if (/Bearer\s+/i.test(trimmed)) return "redacted"
  if (/session_token/i.test(trimmed)) return "redacted"
  if (/cookie/i.test(trimmed) && /[=:].+/.test(trimmed)) return "redacted"
  if (trimmed.length <= BREAKDOWN_KEY_MAX_CHARS) return trimmed
  return `${trimmed.slice(0, BREAKDOWN_KEY_MAX_CHARS - 1)}…`
}

export function isUnsafeGatewayOpsFingerprintFilterValue(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > FINGERPRINT_FILTER_MAX_CHARS) return true
  if (/^igk_[A-Za-z0-9]{20,}/.test(trimmed)) return true
  if (/^sk-[A-Za-z0-9_-]{8,}/.test(trimmed)) return true
  if (/Bearer\s+/i.test(trimmed)) return true
  if (/session_token/i.test(trimmed)) return true
  if (/cookie/i.test(trimmed) && /[=:].+/.test(trimmed)) return true
  if (sanitizeFilterOptionKey(trimmed) === "redacted") return true
  return false
}

function optionsFromBreakdown(rows: BreakdownRow[] | undefined): string[] {
  if (!rows || rows.length === 0) return []
  const seen = new Set<string>()
  const options: string[] = []
  for (const row of rows) {
    const safe = sanitizeFilterOptionKey(row.key)
    if (safe === "redacted" || safe === "unknown") continue
    if (seen.has(safe)) continue
    seen.add(safe)
    options.push(safe)
  }
  return options
}

export function gatewayOpsEnumFilterOptions(): Pick<
  GatewayOpsFilterOptions,
  "sourceSurface" | "outcome" | "errorClass"
> {
  return {
    sourceSurface: GatewayRequestLogSourceSurfaceSchema.options,
    outcome: GatewayRequestLogOutcomeSchema.options,
    errorClass: GatewayRequestLogErrorClassSchema.options,
  }
}

export function buildGatewayOpsFilterOptions(
  summary:
    | {
        providerBreakdown?: BreakdownRow[]
        modelBreakdown?: BreakdownRow[]
        integrationKeyFingerprintBreakdown?: BreakdownRow[]
      }
    | null
    | undefined,
): GatewayOpsFilterOptions {
  const enums = gatewayOpsEnumFilterOptions()
  return {
    ...enums,
    provider: optionsFromBreakdown(summary?.providerBreakdown),
    model: optionsFromBreakdown(summary?.modelBreakdown),
    integrationKeyFingerprint: optionsFromBreakdown(summary?.integrationKeyFingerprintBreakdown),
  }
}

export function stripGatewayOpsForbiddenQueryParams(url: URL): URL {
  const next = new URL(url.href)
  for (const key of GATEWAY_OPS_FORBIDDEN_QUERY_KEYS) {
    next.searchParams.delete(key)
  }
  return next
}

function gatewayOpsHrefFromParams(params: URLSearchParams): string {
  const query = params.toString()
  return query.length > 0 ? `${PAGE_ROUTE}?${query}` : PAGE_ROUTE
}

export function parseGatewayOpsAppliedFilters(url: URL): GatewayOpsAppliedFilter[] {
  const applied: GatewayOpsAppliedFilter[] = []
  for (const key of GATEWAY_OPS_FILTERS_IMPLEMENTED) {
    const raw = url.searchParams.get(key)
    if (raw === null || raw.trim() === "") continue
    const value = raw.trim()
    if (key === "includeRedactedCounts") {
      if (value !== "true" && value !== "1" && value !== "false" && value !== "0") continue
      applied.push({
        key,
        value,
        label: `${FILTER_LABELS[key]}: ${value === "true" || value === "1" ? "on" : "off"}`,
      })
      continue
    }
    if (key === "integrationKeyFingerprint" && isUnsafeGatewayOpsFingerprintFilterValue(value)) {
      continue
    }
    applied.push({
      key,
      value,
      label: `${FILTER_LABELS[key]}: ${sanitizeFilterOptionKey(value)}`,
    })
  }
  return applied
}

export function buildGatewayOpsClearFiltersHref(): string {
  return PAGE_ROUTE
}

export function buildGatewayOpsRemoveFilterHref(url: URL, key: GatewayOpsFilterKey): string {
  const next = new URL(`${url.origin}${PAGE_ROUTE}`)
  for (const filter of parseGatewayOpsAppliedFilters(url)) {
    if (filter.key === key) continue
    next.searchParams.set(filter.key, filter.value)
  }
  return gatewayOpsHrefFromParams(next.searchParams)
}

export function gatewayOpsHasActiveFilters(url: URL): boolean {
  return parseGatewayOpsAppliedFilters(url).length > 0
}

export function gatewayOpsFilteredEmptyDetail(hasActiveFilters: boolean): string {
  if (hasActiveFilters) {
    return "No matching aggregates for the current filters. Clear filters or adjust the date range."
  }
  return "Try a different date range, or open Usage & Limits for broader analytics."
}
