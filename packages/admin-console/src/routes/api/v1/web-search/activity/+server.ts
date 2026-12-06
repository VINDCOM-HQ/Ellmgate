import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse } from "#lib/server/paginate.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { WebAccessActivityQuery, listWebAccessEvents } from "#lib/server/web-access-events.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const query = parseInput(WebAccessActivityQuery, Object.fromEntries(url.searchParams))
    return pageResponse(await listWebAccessEvents(auth.tenantId, query))
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
