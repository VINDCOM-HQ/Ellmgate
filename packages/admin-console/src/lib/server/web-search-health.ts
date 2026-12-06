import { ConsoleCalleeApi } from "@vindcom/platform-core/internal-api/console-callee"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { InternalRoute } from "@vindcom/platform-core/internal-api/route"
import { gatewayServiceTarget } from "#lib/server/gateway-auth.ts"
import { assertDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { houseHeaders } from "#lib/server/request-correlation.ts"

export const SEARCH_HEALTH_TIMEOUT_MS = 10_000
const MAX_HEALTH_RESPONSE_CHARS = 65_536
const EMPTY_CATEGORY = { enabled: [], recentlyUnresponsive: [] }

export const SEARCH_HEALTH_CATEGORIES = ConsoleCalleeApi.SEARCH_HEALTH_CATEGORIES

type GatewayHealthResponse = ConsoleCalleeApi.WebSearchHealth
type CategoryHealthReport = { readonly enabled: readonly string[]; readonly recentlyUnresponsive: readonly string[] }

export type SearchHealthCategory = (typeof SEARCH_HEALTH_CATEGORIES)[number]

export interface SearchIndexHealthReport {
  readonly status: GatewayHealthResponse["status"]
  readonly checkedAt: string
  readonly categories: Readonly<Record<SearchHealthCategory, CategoryHealthReport>>
  readonly reason: ConsoleCalleeApi.WebSearchHealthReason | null
}

export type SearchIndexHealthUnavailableReason =
  | "gateway_not_configured"
  | "tenant_unidentified"
  | "gateway_unreachable"
  | "gateway_error"
  | "invalid_response"

export interface SearchIndexHealthUnavailable {
  readonly status: "unavailable"
  readonly reason: SearchIndexHealthUnavailableReason
  readonly checkedAt: string
}

export type SearchIndexHealth = SearchIndexHealthReport | SearchIndexHealthUnavailable

export interface SearchIndexHealthOptions {
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly now?: () => Date
}

function unavailable(reason: SearchIndexHealthUnavailableReason, now: Date): SearchIndexHealthUnavailable {
  return { status: "unavailable", reason, checkedAt: now.toISOString() }
}

function healthUrl(baseUrl: string): string {
  return InternalRoute.urlFor(baseUrl, ConsoleGatewayContract.route("console.webSearch.health"))
}

function toReport(parsed: GatewayHealthResponse): SearchIndexHealthReport {
  return {
    status: parsed.status,
    checkedAt: parsed.checkedAt,
    categories: {
      general: parsed.categories.general ?? EMPTY_CATEGORY,
      news: parsed.categories.news ?? EMPTY_CATEGORY,
      it: parsed.categories.it ?? EMPTY_CATEGORY,
      science: parsed.categories.science ?? EMPTY_CATEGORY,
    },
    reason: parsed.reason ?? null,
  }
}

function parseReport(raw: string): SearchIndexHealthReport | null {
  if (raw.length > MAX_HEALTH_RESPONSE_CHARS) return null
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = ConsoleCalleeApi.WebSearchHealthResponse.safeParse(body)
  return parsed.success ? toReport(parsed.data.data) : null
}

export async function fetchSearchIndexHealth(
  tenantId: string,
  options: SearchIndexHealthOptions = {},
): Promise<SearchIndexHealth> {
  const now = options.now?.() ?? new Date()
  const target = gatewayServiceTarget()
  if (target.status !== "configured") return unavailable("gateway_not_configured", now)

  try {
    await assertDeploymentTenant(tenantId)
  } catch {
    return unavailable("tenant_unidentified", now)
  }

  const send = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await send(healthUrl(target.baseUrl), {
      method: "GET",
      headers: { ...houseHeaders(), Accept: "application/json", Authorization: target.authorization },
      signal: AbortSignal.timeout(options.timeoutMs ?? SEARCH_HEALTH_TIMEOUT_MS),
    })
  } catch {
    return unavailable("gateway_unreachable", now)
  }

  if (!response.ok) return unavailable("gateway_error", now)

  let raw: string
  try {
    raw = await response.text()
  } catch {
    return unavailable("invalid_response", now)
  }

  return parseReport(raw) ?? unavailable("invalid_response", now)
}
