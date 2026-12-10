import { requireRole } from "#lib/server/auth.ts"
import { apiErrorResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { isPricePerTokenBenchmarkKey, PRICE_PER_TOKEN_BENCHMARK_KEYS } from "#lib/server/price-per-token-catalog.ts"
import { isPricePerTokenApiEndpointSlug, PRICE_PER_TOKEN_API_ENDPOINTS } from "#lib/server/price-per-token-endpoints.ts"
import { refreshMarketDataset } from "#lib/server/market-intelligence-datasets.ts"
import { MarketRefreshBody } from "#lib/server/market-intelligence-refresh-request.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, MarketRefreshBody)
    if (body.dataset === "benchmarks" && !isPricePerTokenBenchmarkKey(body.benchmark)) {
      return apiErrorResponse(
        {
          status: 400,
          code: "unsupported_benchmark",
          message: "Unsupported benchmark key",
          details: { available: PRICE_PER_TOKEN_BENCHMARK_KEYS },
        },
        NO_STORE,
      )
    }
    if (body.dataset === "endpoint_models" && !isPricePerTokenApiEndpointSlug(body.endpoint)) {
      return apiErrorResponse(
        {
          status: 400,
          code: "unsupported_endpoint",
          message: "Unsupported API endpoint",
          details: { available: PRICE_PER_TOKEN_API_ENDPOINTS.map((entry) => entry.slug) },
        },
        NO_STORE,
      )
    }
    const result = await refreshMarketDataset(auth.tenantId, body)
    await recordConsoleChange(auth, request, 200, {
      resource: "market_intelligence",
      action: "market_intelligence.refresh",
      fields: [],
      details: { dataset: body.dataset },
    })
    return Response.json(
      { data: { dataset: body.dataset, fetchedAt: result.fetchedAt.toISOString() } },
      { headers: NO_STORE },
    )
  } catch (error) {
    return handleError(error)
  }
}
