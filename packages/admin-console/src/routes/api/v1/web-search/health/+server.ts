import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { fetchSearchIndexHealth, type SearchIndexHealth } from "#lib/server/web-search-health.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { RequestHandler } from "./$types"

async function checkHealth(tenantId: string): Promise<SearchIndexHealth> {
  try {
    return await fetchSearchIndexHealth(tenantId)
  } catch {
    logger.warn("search index health check failed")
    return {
      status: "unavailable",
      reason: "gateway_error",
      checkedAt: new Date().toISOString(),
    }
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const health = await checkHealth(auth.tenantId)
    return Response.json({ data: health }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
