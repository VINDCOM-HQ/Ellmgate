import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { findTenantActivation } from "#lib/server/enrollment/activation-read.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { revokeActivations } from "#lib/server/enrollment/revocation-service.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { NO_STORE, rateLimitedResponse } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

const ActivationId = z.string().uuid()

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    if (auth.session) validateCsrf(request, auth.session)
    const clientAddress = trustedClientAddress(request)
    if (!(await allowEnrollmentRequest("revoke", { address: clientAddress, subject: auth.userId, global: true }))) {
      return rateLimitedResponse()
    }
    const id = parseInput(ActivationId, params.id)
    const activation = await findTenantActivation(auth.tenantId, id)
    if (!activation) throw new ApiError(404, "Activation not found")

    const actor = await resolveAdminActor(auth)
    const result = await revokeActivations({
      tenantId: auth.tenantId,
      actorUserId: actor.userUuid,
      actorAuditId: actor.auditId,
      actorEmail: actor.email,
      clientAddress,
      scope: { kind: "ids", ids: [id] },
      now: new Date(nowMs()),
    })
    const status = result.revokedIds.length > 0 ? "revoked" : activation.status
    return Response.json(
      { data: { id, status, registrationsRevoked: result.registrationsRevoked } },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
