import { requireAuth } from "#lib/server/auth.ts"
import { buildContext, enforceCsrf, errorResponse, ok } from "#lib/server/session-export/http.ts"
import { revokeExport } from "#lib/server/session-export/manage.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    enforceCsrf(auth, request)
    const ctx = await buildContext(auth, request)
    return ok(await revokeExport(ctx, params.id))
  } catch (e) {
    return errorResponse(e)
  }
}
