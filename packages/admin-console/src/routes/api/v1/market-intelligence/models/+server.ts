import { z } from "zod"
import { requireAuth } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { PRICE_PER_TOKEN_CATALOG_MAX_LIMIT } from "#lib/server/price-per-token-catalog.ts"
import { readAuthorModels, readModels } from "#lib/server/market-intelligence-datasets.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const querySchema = z.strictObject({
  author: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(PRICE_PER_TOKEN_CATALOG_MAX_LIMIT).optional(),
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAuth(request)
    const query = parseInput(querySchema, Object.fromEntries(url.searchParams))
    const snapshot = query.author
      ? await readAuthorModels(auth.tenantId, query.author)
      : await readModels(auth.tenantId)
    const models = query.limit ? snapshot.data.slice(0, query.limit) : snapshot.data
    return Response.json(
      { data: { models, fetchedAt: snapshot.fetchedAt.toISOString(), stale: snapshot.stale } },
      { headers: NO_STORE },
    )
  } catch (error) {
    return handleError(error)
  }
}
