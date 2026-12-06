import { requireAuth } from "#lib/server/auth.ts"
import { buildContext, errorResponse, ok } from "#lib/server/session-export/http.ts"
import { readExportContent } from "#lib/server/session-export/service.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const ctx = await buildContext(auth, request)
    return ok(await readExportContent(ctx, params.id))
  } catch (e) {
    return errorResponse(e)
  }
}
