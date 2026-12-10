import { ApiError } from "@vindcom/platform-core/http/api-error"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import {
  ChangeId,
  NO_STORE,
  recordHistoryRead,
  requireHistoryAccess,
  versionView,
} from "#lib/server/console-change-history-http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const access = await requireHistoryAccess(request)
    const auditId = parseInput(ChangeId, params.id)
    const version = await access.history.version(access.host, access.auth.tenantId, auditId)
    if (!version) throw new ApiError(404, "Change not found", "not_found")
    const headId = await access.history.headId(access.auth.tenantId, version.resource, version.resourceKey)
    await recordHistoryRead(access, request, { resource: version.resource, auditId })
    return Response.json({ data: { version: versionView(access, version), headId } }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
