import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { requireThreatFeedAdmin, threatFeedAudit } from "#lib/server/web-threat-feeds/admin.ts"
import { loadThreatFeeds } from "#lib/server/web-threat-feeds/runtime.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireThreatFeedAdmin(request)
    const feeds = await loadThreatFeeds()
    return Response.json({ data: await feeds.list(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireThreatFeedAdmin(request)
    const feeds = await loadThreatFeeds()
    const body = await parseBody(request, feeds.createSchema)
    return await createdOnce("web-search.threat-feeds", request, auth, body, async () => {
      const feed = await feeds.create(auth.tenantId, body, threatFeedAudit(auth, request))
      return createdResponse(request, feed.id, { data: feed }, NO_STORE)
    })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
