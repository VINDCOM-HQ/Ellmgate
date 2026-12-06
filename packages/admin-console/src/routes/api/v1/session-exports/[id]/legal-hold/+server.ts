import { requireAuth } from "#lib/server/auth.ts"
import { buildContext, enforceCsrf, errorResponse, ok } from "#lib/server/session-export/http.ts"
import { readJsonBody } from "#lib/server/session-export/json-body.ts"
import { setLegalHold } from "#lib/server/session-export/manage.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    enforceCsrf(auth, request)
    const body = await readJsonBody(request)
    const ctx = await buildContext(auth, request)
    return ok(await setLegalHold(ctx, params.id, body))
  } catch (e) {
    return errorResponse(e)
  }
}
