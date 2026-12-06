import { requireAuth, validateCsrf } from "#lib/server/auth.ts"
import { resolveUserId } from "#lib/server/chat-utils.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { auditLog } from "#lib/server/audit.ts"
import { dismissGettingStartedChecklist } from "#lib/getting-started/sync-progress.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    if (auth.session) {
      validateCsrf(request, auth.session)
    }
    const dbUserId = await resolveUserId(auth)
    await dismissGettingStartedChecklist(auth.tenantId, dbUserId)
    await auditLog(auth, request, 200, {
      resource: "getting_started_checklist",
      resourceId: dbUserId,
      action: "getting_started.dismiss",
      details: { dismissed: true },
    })
    return Response.json({ data: { dismissed: true } }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
