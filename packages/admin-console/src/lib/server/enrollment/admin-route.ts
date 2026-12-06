import { requireRole, validateCsrf, type AuthContext } from "#lib/server/auth.ts"
import { resolveAdminActor, type AdminActor } from "./admin-actor"
import { rateLimitedResponse } from "./http"
import { allowEnrollmentRequest, trustedClientAddress } from "./rate-limits"
import type { AdminActorRef } from "./user-key-revocation"

export type AdminContext = {
  readonly auth: AuthContext
  readonly actor: AdminActor
  readonly actorRef: AdminActorRef
  readonly clientAddress: string
}

export async function adminMutation(request: Request): Promise<AdminContext | Response> {
  const auth = await requireRole(request, "manage_devices")
  if (auth.session) validateCsrf(request, auth.session)
  const clientAddress = trustedClientAddress(request)
  if (!(await allowEnrollmentRequest("revoke", { address: clientAddress, subject: auth.userId, global: true }))) {
    return rateLimitedResponse()
  }
  const actor = await resolveAdminActor(auth)
  return {
    auth,
    actor,
    actorRef: { userUuid: actor.userUuid, auditId: actor.auditId, email: actor.email, clientAddress },
    clientAddress,
  }
}
