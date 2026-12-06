import { requireAuth } from "#lib/server/auth.ts"
import { resolveUserId } from "#lib/server/chat-utils.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { computeGettingStartedStatus } from "#lib/getting-started/compute-status.ts"
import { gettingStartedResponseSchema } from "#lib/getting-started/tasks.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const permissionFlags = await getMergedPermissionFlags(auth)
    const dbUserId = await resolveUserId(auth)
    const data = await computeGettingStartedStatus(auth.tenantId, permissionFlags, { dbUserId })
    const payload = gettingStartedResponseSchema.parse({ data })
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
