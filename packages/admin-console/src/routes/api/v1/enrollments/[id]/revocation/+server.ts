import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { auditLog } from "#lib/server/audit.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { toTokenInfo } from "#lib/server/enrollment/token-service.ts"
import { revokeEnrollmentToken, tokenDeviceCount } from "#lib/server/enrollment/token-lifecycle.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

const TokenId = z.string().uuid()

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    if (auth.session) validateCsrf(request, auth.session)
    const id = parseInput(TokenId, params.id)
    const outcome = await revokeEnrollmentToken({
      tenantId: auth.tenantId,
      id,
      actorUserId: await resolveActorUserId(auth),
      now: new Date(nowMs()),
    })
    if (outcome.kind === "not_found") throw new ApiError(404, "Enrollment token not found")
    if (outcome.kind === "revoked") {
      await auditLog(auth, request, 200, {
        action: "enrollment_token_revoke",
        resource: "enrollment_token",
        resourceId: id,
      })
    }
    const deviceCount = await tokenDeviceCount(auth.tenantId, id)
    return Response.json({ data: toTokenInfo(outcome.row, deviceCount) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
