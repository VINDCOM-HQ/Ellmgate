import { z } from "zod"
import { requireAuth } from "#lib/server/auth.ts"
import { handleError, apiErrorResponse, parseInput } from "#lib/server/api-utils.ts"
import {
  isPricePerTokenApiEndpointSlug,
  PRICE_PER_TOKEN_API_ENDPOINTS,
  PRICE_PER_TOKEN_ENDPOINT_MODEL_MAX_LIMIT,
} from "#lib/server/price-per-token-endpoints.ts"
import { readEndpointModels } from "#lib/server/market-intelligence-datasets.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const querySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(PRICE_PER_TOKEN_ENDPOINT_MODEL_MAX_LIMIT).optional(),
})

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireAuth(request)
    const endpoint = params.slug?.trim() ?? ""
    if (!isPricePerTokenApiEndpointSlug(endpoint)) {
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
    const query = parseInput(querySchema, Object.fromEntries(url.searchParams))
    const snapshot = await readEndpointModels(auth.tenantId, endpoint)
    const models = query.limit ? snapshot.data.slice(0, query.limit) : snapshot.data
    return Response.json(
      { data: { endpoint, models, fetchedAt: snapshot.fetchedAt.toISOString(), stale: snapshot.stale } },
      { headers: NO_STORE },
    )
  } catch (error) {
    return handleError(error)
  }
}
