import { handleError, parseInput } from "#lib/server/api-utils.ts"
import {
  HistoryQuery,
  NO_STORE,
  recordHistoryRead,
  requireHistoryAccess,
  restoreSupported,
  versionView,
} from "#lib/server/console-change-history-http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const access = await requireHistoryAccess(request)
    const query = parseInput(HistoryQuery, Object.fromEntries(url.searchParams))
    const page = await access.history.history(access.host, { tenantId: access.auth.tenantId, ...query })
    await recordHistoryRead(access, request, { resource: query.resource, count: page.versions.length })
    return Response.json(
      {
        data: {
          versions: page.versions.map((version) => versionView(access, version)),
          headId: page.headId,
          restoreSupported: restoreSupported(query.resource),
        },
      },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
