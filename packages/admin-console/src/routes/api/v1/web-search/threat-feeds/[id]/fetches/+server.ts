import { apiErrorResponse, handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { requireThreatFeedAdmin, threatFeedAudit } from "#lib/server/web-threat-feeds/admin.ts"
import { loadThreatFeeds } from "#lib/server/web-threat-feeds/runtime.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireThreatFeedAdmin(request)
    const feeds = await loadThreatFeeds()
    const outcome = await feeds.refresh(auth.tenantId, params.id, threatFeedAudit(auth, request))
    if (outcome.status === "error") {
      return apiErrorResponse(
        { status: 502, code: "threat_feed_fetch_failed", message: "The threat feed could not be fetched" },
        NO_STORE,
      )
    }
    return Response.json({ data: outcome }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
