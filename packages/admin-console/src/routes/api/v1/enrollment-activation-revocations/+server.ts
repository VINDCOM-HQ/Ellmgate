import { nowMs } from "@vindcom/admin-console-core/clock"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { revokeActivations, type RevokeScope } from "#lib/server/enrollment/revocation-service.ts"
import { REVOKE_ALL_WORDING } from "#lib/server/enrollment/step-up.ts"
import { requireOwnerStepUp } from "#lib/server/enrollment/owner-step-up.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { NO_STORE, rateLimitedResponse } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

function scopeOf(selection: EnrollmentToken.RevokeSelection): RevokeScope {
  switch (selection.scope) {
    case "selected":
      return { kind: "ids", ids: selection.activationIds }
    case "token":
      return { kind: "token", tokenId: selection.tokenId }
    case "all":
      return { kind: "all" }
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    if (auth.session) validateCsrf(request, auth.session)
    const clientAddress = trustedClientAddress(request)
    if (!(await allowEnrollmentRequest("revoke", { address: clientAddress, subject: auth.userId, global: true }))) {
      return rateLimitedResponse()
    }
    const selection = await parseBody(request, EnrollmentToken.RevokeSelection)
    const actor = await resolveAdminActor(auth)
    if (selection.scope === "all") {
      await requireOwnerStepUp(auth, actor, selection.password, clientAddress, REVOKE_ALL_WORDING)
    }

    const result = await revokeActivations({
      tenantId: auth.tenantId,
      actorUserId: actor.userUuid,
      actorAuditId: actor.auditId,
      actorEmail: actor.email,
      clientAddress,
      scope: scopeOf(selection),
      now: new Date(nowMs()),
    })
    return Response.json(
      {
        data: {
          scope: selection.scope,
          revoked: result.revokedIds.length,
          revokedIds: result.revokedIds,
          registrationsRevoked: result.registrationsRevoked,
        },
      },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}
