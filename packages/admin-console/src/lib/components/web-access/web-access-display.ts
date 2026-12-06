import type { ConsoleCalleeApi } from "@vindcom/platform-core/internal-api/console-callee"
import type { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import type { SearchIndexHealthUnavailableReason } from "#lib/server/web-search-health.ts"
import { categoryLabel } from "./web-category-view"

export const ACTIVITY_KIND_OPTIONS = [
  { value: "", label: "All kinds" },
  { value: "search", label: "Search" },
  { value: "fetch", label: "Page fetch" },
  { value: "shell_egress", label: "Shell egress" },
  { value: "mcp", label: "MCP tool" },
] as const

export const ACTIVITY_OUTCOME_OPTIONS = [
  { value: "", label: "All outcomes" },
  { value: "allowed", label: "Allowed" },
  { value: "blocked", label: "Blocked" },
  { value: "would_block", label: "Would block" },
  { value: "error", label: "Error" },
] as const

const KIND_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  ACTIVITY_KIND_OPTIONS.filter((option) => option.value).map((option) => [option.value, option.label]),
)

const OUTCOME_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  ACTIVITY_OUTCOME_OPTIONS.filter((option) => option.value).map((option) => [option.value, option.label]),
)

const OUTCOME_BADGES: Readonly<Record<string, string>> = {
  allowed: "badge-green",
  blocked: "badge-red",
  would_block: "badge-amber",
  error: "badge-gray",
}

const HEALTH_BADGES: Readonly<Record<string, string>> = {
  ok: "badge-green",
  degraded: "badge-amber",
  down: "badge-red",
  not_configured: "badge-gray",
  unavailable: "badge-gray",
}

const HEALTH_LABELS: Readonly<Record<string, string>> = {
  ok: "Healthy",
  degraded: "Degraded",
  down: "Down",
  not_configured: "Not configured",
  unavailable: "Unknown",
}

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind
}

export function outcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? outcome
}

export function outcomeBadge(outcome: string): string {
  return OUTCOME_BADGES[outcome] ?? "badge-gray"
}

export function healthBadge(status: string): string {
  return HEALTH_BADGES[status] ?? "badge-gray"
}

export function healthLabel(status: string): string {
  return HEALTH_LABELS[status] ?? "Unknown"
}

const CLIENT_REPORTED_LABEL = "Reported by the user's device"

type LabelledDetail = Exclude<GatewayRecordsApi.WebAccessDetail, "category">

const DETAIL_LABELS: Readonly<Record<LabelledDetail, string>> = {
  policy: "Domain policy",
  threat_feed: "Threat feed",
  categories_unavailable: "Category list unavailable",
  threat_feed_unavailable: "Threat feed unavailable",
  unrecognised_host: "Host name could not be checked",
  dlp: "Sensitive data check",
  secret_detected: "Contained a credential or secret",
  observe_mode: "Observe mode, not enforced",
  private_address: "Private or internal address",
  fetch_failed: "Page could not be fetched",
  index_unavailable: "Search index unavailable",
  rate_limited: "Too many requests",
  internal_error: "Gateway error",
  invalid_request: "Request was not valid",
  too_many_urls: "Too many web addresses to check",
  arguments_too_deep: "Tool arguments too deeply nested to check",
  unparseable_url: "Web address could not be read",
}

export interface WebAccessEventDetail {
  readonly detail: GatewayRecordsApi.WebAccessDetail | null
  readonly categoryId: string | null
  readonly clientReported: boolean
}

function reasonLabel(detail: GatewayRecordsApi.WebAccessDetail | null, categoryId: string | null): string {
  if (detail === null) return ""
  if (detail === "category") return `Category: ${categoryLabel(categoryId ?? "")}`
  return DETAIL_LABELS[detail]
}

export function detailLabel(event: WebAccessEventDetail): string {
  const reason = reasonLabel(event.detail, event.categoryId)
  if (!event.clientReported) return reason
  return reason ? `${CLIENT_REPORTED_LABEL}: ${reason}` : CLIENT_REPORTED_LABEL
}

export type HealthReasonCode =
  | ConsoleCalleeApi.WebSearchHealthReason
  | SearchIndexHealthUnavailableReason
  | "request_failed"

const HEALTH_REASON_TEXT: Record<HealthReasonCode, string> = {
  not_configured:
    "No search index is configured. The deployment operator must run the bundled search index and set GATEWAY_WEB_SEARCH_URL on the gateway.",
  unreachable: "The search index could not be reached or did not return its configuration.",
  client_unavailable: "The gateway could not create its search index client.",
  no_general_engines: "The search index has no search engines enabled for general searches.",
  general_engines_unresponsive:
    "Every search engine used for general searches stopped responding in the last 30 minutes.",
  some_engines_failing:
    "Some search engines stopped responding in the last 30 minutes. Searches still work but may return fewer results.",
  gateway_not_configured:
    "The gateway is not configured for this console, so search index health cannot be checked. Set GATEWAY_URL and CONSOLE_TO_GATEWAY_TOKEN.",
  tenant_unidentified: "This organisation could not be identified to the gateway, so search index health is unknown.",
  gateway_unreachable: "The gateway could not be reached, so search index health is unknown.",
  gateway_error: "The gateway could not report search index health right now.",
  invalid_response: "The gateway's health report could not be read.",
  request_failed: "Search index health could not be checked. Refresh to try again.",
}

export function healthReasonText(reason: HealthReasonCode): string {
  return HEALTH_REASON_TEXT[reason]
}

const HOST_NOT_RECORDED = "Not recorded"

export function hostLabel(host: string | null, kind: string): string {
  if (host) return host
  return kind === "search" ? "" : HOST_NOT_RECORDED
}

export function formatCounts(
  resultCount: number | null,
  withheldCount: number | null,
  outcome: string = "allowed",
): string {
  if (resultCount === null && withheldCount === null) return ""
  const shown = resultCount === null ? "" : `${resultCount} shown`
  const withheldText = outcome === "would_block" ? `would have withheld ${withheldCount}` : `${withheldCount} withheld`
  const withheld = withheldCount ? withheldText : ""
  return [shown, withheld].filter(Boolean).join(", ")
}

export function formatTotal(total: number, capped: boolean): string {
  return capped ? `${total.toLocaleString("en-AU")}+` : total.toLocaleString("en-AU")
}

export function activityFilterString(filters: { readonly kind: string; readonly outcome: string }): string {
  const params = new URLSearchParams()
  if (filters.kind) params.set("kind", filters.kind)
  if (filters.outcome) params.set("outcome", filters.outcome)
  return params.toString()
}

export function activityQueryString(filters: {
  readonly kind: string
  readonly outcome: string
  readonly cursor: string | null
  readonly limit: number
}): string {
  const params = new URLSearchParams(activityFilterString(filters))
  if (filters.cursor) params.set("cursor", filters.cursor)
  params.set("limit", String(filters.limit))
  return params.toString()
}
