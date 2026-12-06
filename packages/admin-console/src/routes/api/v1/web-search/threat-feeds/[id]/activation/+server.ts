import { handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { requireThreatFeedAdmin, threatFeedAudit } from "#lib/server/web-threat-feeds/admin.ts"
import { loadThreatFeeds } from "#lib/server/web-threat-feeds/runtime.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireThreatFeedAdmin(request)
    const feeds = await loadThreatFeeds()
    const feed = await feeds.activate(auth.tenantId, params.id, threatFeedAudit(auth, request))
    return Response.json({ data: feed }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
