import { z } from "zod"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { adminMutation } from "#lib/server/enrollment/admin-route.ts"
import { clearUserKeyBlock } from "#lib/server/enrollment/user-key-revocation.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

const Id = z.string().uuid()

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const context = await adminMutation(request)
    if (context instanceof Response) return context
    const activationId = parseInput(Id, params.id)
    const userId = parseInput(Id, params.userId)
    const cleared = await clearUserKeyBlock({
      tenantId: context.auth.tenantId,
      activationId,
      userId,
      actor: context.actorRef,
    })
    if (!cleared) throw new ApiError(404, "Block not found")
    return new Response(null, { status: 204, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
