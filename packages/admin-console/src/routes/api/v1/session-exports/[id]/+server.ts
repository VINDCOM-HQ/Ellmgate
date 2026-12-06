import { requireAuth } from "#lib/server/auth.ts"
import { buildContext, enforceCsrf, errorResponse, noContent, ok } from "#lib/server/session-export/http.ts"
import { readJsonBody } from "#lib/server/session-export/json-body.ts"
import { deleteExport, patchExport } from "#lib/server/session-export/manage.ts"
import { getExportDetail } from "#lib/server/session-export/service.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const ctx = await buildContext(auth, request)
    return ok(await getExportDetail(ctx, params.id))
  } catch (e) {
    return errorResponse(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    enforceCsrf(auth, request)
    const body = await readJsonBody(request)
    const ctx = await buildContext(auth, request)
    return ok(await patchExport(ctx, params.id, body))
  } catch (e) {
    return errorResponse(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    enforceCsrf(auth, request)
    const ctx = await buildContext(auth, request)
    await deleteExport(ctx, params.id)
    return noContent()
  } catch (e) {
    return errorResponse(e)
  }
}
