import { z } from "zod"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { adminMutation } from "#lib/server/enrollment/admin-route.ts"
import { revokeUserKeyByAdmin } from "#lib/server/enrollment/user-key-revocation.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

const UserKeyId = z.string().uuid()

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const context = await adminMutation(request)
    if (context instanceof Response) return context
    const id = parseInput(UserKeyId, params.id)
    const body = await parseBody(request, EnrollmentUserKeyAdmin.RevokeKey)
    const result = await revokeUserKeyByAdmin({
      tenantId: context.auth.tenantId,
      userKeyId: id,
      block: body.block,
      actor: context.actorRef,
    })
    if (!result.found) throw new ApiError(404, "User key not found")
    return Response.json(
      { data: { id, revoked: result.revoked, blocked: result.blocked, activationId: result.activationId } },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
