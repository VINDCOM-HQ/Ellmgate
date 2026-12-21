import { z } from "zod"
import { ConsoleCalleeApi } from "@vindcom/platform-core/internal-api/console-callee"
import type { SearchIndexHealthUnavailableReason } from "#lib/server/web-search-health.ts"
import { consoleFetch, type ConsoleFetch } from "#lib/console-fetch.ts"
import { GATEWAY_SETUP_DOCS_URL } from "#lib/gateway-reachability.ts"
import { healthReasonText } from "./web-access-display"

export const SEARCH_HEALTH_PATH = "/api/v1/web-search/health"
export const SEARCH_SERVICE_SETUP_DOCS_URL = "https://docs.ellmgate.ai/deploy/docker-compose/#search-index-searxng"
export const SEARCH_SERVICE_TROUBLESHOOTING_DOCS_URL =
  "https://docs.ellmgate.ai/admin-console/web-search-policy/#search-service-status"

const UNAVAILABLE_REASONS = [
  "gateway_not_configured",
  "tenant_unidentified",
  "gateway_unreachable",
  "gateway_error",
  "invalid_response",
  "request_failed",
] as const satisfies readonly (SearchIndexHealthUnavailableReason | "request_failed")[]

const UnavailableReason = z.enum(UNAVAILABLE_REASONS)

const CategoryHealth = z.object({
  enabled: z.array(z.string()),
  recentlyUnresponsive: z.array(z.string()),
})

const SearchHealthReport = z.object({
  status: z.enum(["ok", "degraded", "down", "not_configured"]),
  checkedAt: z.string(),
  categories: z.object({
    general: CategoryHealth,
    news: CategoryHealth,
    it: CategoryHealth,
    science: CategoryHealth,
  }),
  reason: ConsoleCalleeApi.WebSearchHealthReason.nullable(),
})

const SearchHealthUnavailable = z.object({
  status: z.literal("unavailable"),
  reason: UnavailableReason,
  checkedAt: z.string(),
})

export const SearchHealth = z.discriminatedUnion("status", [SearchHealthReport, SearchHealthUnavailable])
export type SearchHealth = z.infer<typeof SearchHealth>
export type SearchHealthReport = z.infer<typeof SearchHealthReport>

const SearchHealthReply = z.object({ data: SearchHealth })

export type SearchServiceTone = "success" | "warning" | "error"

export interface SearchServiceStatusView {
  readonly tone: SearchServiceTone
  readonly label: string
  readonly headline: string
  readonly detail: string
  readonly docs: { readonly href: string; readonly label: string } | null
}

const SETUP_LINK = { href: SEARCH_SERVICE_SETUP_DOCS_URL, label: "How to deploy the search service" }
const TROUBLESHOOTING_LINK = { href: SEARCH_SERVICE_TROUBLESHOOTING_DOCS_URL, label: "Search service troubleshooting" }
const GATEWAY_LINK = { href: GATEWAY_SETUP_DOCS_URL, label: "How to set up the gateway" }

const SETUP_REASONS: ReadonlySet<string> = new Set(["not_configured", "unreachable", "client_unavailable"])

function requestFailed(now: Date): SearchHealth {
  return { status: "unavailable", reason: "request_failed", checkedAt: now.toISOString() }
}

export async function fetchSearchServiceHealth(
  send: ConsoleFetch = consoleFetch,
  now: () => Date = () => new Date(),
): Promise<SearchHealth> {
  try {
    const response = await send(SEARCH_HEALTH_PATH)
    if (!response.ok) return requestFailed(now())
    const reply = SearchHealthReply.safeParse(await response.json().catch(() => null))
    return reply.success ? reply.data.data : requestFailed(now())
  } catch {
    return requestFailed(now())
  }
}

function downView(reason: SearchHealthReport["reason"]): SearchServiceStatusView {
  const needsSetup = reason === null || SETUP_REASONS.has(reason)
  return {
    tone: "error",
    label: "Not working",
    headline: "Web search is not working.",
    detail: `${reason ? healthReasonText(reason) : "The search service is down."} Agents are told search is unavailable until it is fixed. Page fetches are not affected.`,
    docs: needsSetup ? SETUP_LINK : TROUBLESHOOTING_LINK,
  }
}

export function searchServiceStatusView(health: SearchHealth): SearchServiceStatusView {
  switch (health.status) {
    case "ok":
      return {
        tone: "success",
        label: "Working",
        headline: "Web search is working.",
        detail: "The gateway reached the search service and its search engines are responding.",
        docs: null,
      }
    case "degraded":
      return {
        tone: "warning",
        label: "Fewer sources",
        headline: "Web search is working with fewer sources.",
        detail: health.reason ? healthReasonText(health.reason) : "Some search engines are not responding.",
        docs: TROUBLESHOOTING_LINK,
      }
    case "down":
      return downView(health.reason)
    case "not_configured":
      return {
        tone: "error",
        label: "Not set up",
        headline: "Web search will not work until the search service is deployed.",
        detail:
          "Searches run on a search service (SearXNG) that must run alongside the gateway and admin console, with the gateway's GATEWAY_WEB_SEARCH_URL pointing at it. Until then agents are told search is unavailable. Page fetches are not affected.",
        docs: SETUP_LINK,
      }
    case "unavailable":
      return {
        tone: "warning",
        label: "Unknown",
        headline: "Web search status is unknown.",
        detail: healthReasonText(health.reason),
        docs: health.reason === "request_failed" ? null : GATEWAY_LINK,
      }
  }
}

const TONE_ALERT: Readonly<Record<SearchServiceTone, string>> = {
  success: "alert-success",
  warning: "alert-warning",
  error: "alert-error",
}

const TONE_DOT: Readonly<Record<SearchServiceTone, "green" | "amber" | "red">> = {
  success: "green",
  warning: "amber",
  error: "red",
}

export function searchServiceAlertClass(tone: SearchServiceTone): string {
  return TONE_ALERT[tone]
}

export function searchServiceDotTone(tone: SearchServiceTone): "green" | "amber" | "red" {
  return TONE_DOT[tone]
}
