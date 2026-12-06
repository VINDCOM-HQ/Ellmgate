import { requireAuth } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { getPricePerTokenAvailability } from "#lib/server/price-per-token-connection.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const status = await getPricePerTokenAvailability(auth.tenantId)
    return Response.json({ data: status }, { headers: NO_STORE })
  } catch (error) {
    return handleError(error)
  }
}
