import { requireAuth } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { readProviderComparison } from "#lib/server/market-intelligence-datasets.ts"
import { MarketModelSlug } from "#lib/server/market-intelligence-refresh-request.ts"
import { z } from "zod"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const querySchema = z.strictObject({ slug: MarketModelSlug })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAuth(request)
    const query = parseInput(querySchema, Object.fromEntries(url.searchParams))
    const snapshot = await readProviderComparison(auth.tenantId, query.slug)
    return Response.json(
      { data: { ...snapshot.data, fetchedAt: snapshot.fetchedAt.toISOString(), stale: snapshot.stale } },
      { headers: NO_STORE },
    )
  } catch (error) {
    return handleError(error)
  }
}
