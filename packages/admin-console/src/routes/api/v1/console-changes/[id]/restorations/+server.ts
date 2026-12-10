import { handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import {
  ChangeId,
  NO_STORE,
  RestoreBody,
  requireHistoryAccess,
  restoreVersion,
} from "#lib/server/console-change-history-http.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const access = await requireHistoryAccess(request)
    const auditId = parseInput(ChangeId, params.id)
    const body = await parseBody(request, RestoreBody)
    const restored = await restoreVersion(access, request, auditId, body)
    return Response.json({ data: restored }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
