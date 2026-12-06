import { z } from "zod"
import { requireAuth } from "#lib/server/auth.ts"
import { handleError, apiErrorResponse, parseInput } from "#lib/server/api-utils.ts"
import {
  isPricePerTokenBenchmarkKey,
  PRICE_PER_TOKEN_BENCHMARK_KEYS,
  PRICE_PER_TOKEN_BENCHMARK_MAX_LIMIT,
} from "#lib/server/price-per-token-catalog.ts"
import { readBenchmarks } from "#lib/server/market-intelligence-datasets.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const querySchema = z.strictObject({
  benchmark: z.string().min(1).max(64).default("intelligence"),
  limit: z.coerce.number().int().min(1).max(PRICE_PER_TOKEN_BENCHMARK_MAX_LIMIT).optional(),
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAuth(request)
    const query = parseInput(querySchema, Object.fromEntries(url.searchParams))
    if (!isPricePerTokenBenchmarkKey(query.benchmark)) {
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
    const snapshot = await readBenchmarks(auth.tenantId, query.benchmark)
    const results = query.limit ? snapshot.data.results.slice(0, query.limit) : snapshot.data.results
    return Response.json(
      {
        data: { ...snapshot.data, results, fetchedAt: snapshot.fetchedAt.toISOString(), stale: snapshot.stale },
      },
      { headers: NO_STORE },
    )
  } catch (error) {
    return handleError(error)
  }
}
