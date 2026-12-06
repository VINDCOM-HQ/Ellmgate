import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { WebAccessActivityFilter, countWebAccessActivity } from "#lib/server/web-access-events.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const filter = parseInput(WebAccessActivityFilter, Object.fromEntries(url.searchParams))
    const count = await countWebAccessActivity(auth.tenantId, filter)
    return Response.json({ data: count }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
