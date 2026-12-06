import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { requireThreatFeedAdmin, threatFeedAudit } from "#lib/server/web-threat-feeds/admin.ts"
import { loadThreatFeeds } from "#lib/server/web-threat-feeds/runtime.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireThreatFeedAdmin(request)
    const feeds = await loadThreatFeeds()
    return Response.json({ data: await feeds.get(auth.tenantId, params.id) }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireThreatFeedAdmin(request)
    const feeds = await loadThreatFeeds()
    const body = await parseBody(request, feeds.updateSchema)
    const feed = await feeds.update(auth.tenantId, params.id, body, threatFeedAudit(auth, request))
    return Response.json({ data: feed }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireThreatFeedAdmin(request)
    const feeds = await loadThreatFeeds()
    await feeds.remove(auth.tenantId, params.id, threatFeedAudit(auth, request))
    return new Response(null, { status: 204, headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
