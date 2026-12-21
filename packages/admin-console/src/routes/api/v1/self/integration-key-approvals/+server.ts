import { withTenantDbTransaction } from "#db"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { activeIntegrationKeyApprovals } from "#lib/server/integration-key-approval.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "console_access")
    if (!auth.session) throw new ApiError(401, "A console session is required")
    const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const userId = await resolveActorUserId(auth)
      if (!userId) return []
      const rows = await activeIntegrationKeyApprovals(tx, auth.tenantId, userId)
      return rows.map(({ id, label, expiresInHours }) => ({ id, label, expiresInHours }))
    })
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
