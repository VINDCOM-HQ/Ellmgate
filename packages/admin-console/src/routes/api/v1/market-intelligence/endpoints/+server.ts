import { requireAuth } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { listPricePerTokenApiEndpoints } from "#lib/server/price-per-token-endpoints.ts"
import { getPricePerTokenAvailability } from "#lib/server/price-per-token-connection.ts"
import type { RequestHandler } from "./$types"
import { marketIntelligenceUnavailable } from "#lib/server/price-per-token-errors.ts"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const status = await getPricePerTokenAvailability(auth.tenantId)
    if (!status.available) throw marketIntelligenceUnavailable(status)
    return Response.json({ data: { endpoints: listPricePerTokenApiEndpoints() } }, { headers: NO_STORE })
  } catch (error) {
    return handleError(error)
  }
}
