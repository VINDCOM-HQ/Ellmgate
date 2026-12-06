import { SessionStore } from "#lib/server/session-store.ts"
import { auditAuthEvent } from "#lib/server/auth.ts"
import { isAllowedAuthMutationOrigin } from "#lib/server/auth-mutation-origin.ts"
import { sessionCookieName, clearAuthCookies } from "#lib/server/session-cookies.ts"
import type { RequestHandler } from "./$types"
import { apiErrorResponse } from "#lib/server/api-utils.ts"
import { requestClientAddress } from "#lib/server/client-address.ts"
import { idpSubjectSpace } from "#lib/server/subject-space.ts"

export const DELETE: RequestHandler = async ({ cookies, request }) => {
  if (!isAllowedAuthMutationOrigin(request)) {
    return apiErrorResponse({ status: 403, message: "Forbidden" })
  }

  const sessionId = cookies.get(sessionCookieName())
  if (!sessionId) {
    clearAuthCookies(cookies)
    return new Response(null, { status: 204 })
  }

  const session = await SessionStore.get(sessionId)
  if (session) {
    const ip = requestClientAddress(request)
    await auditAuthEvent("logout", {
      tenantId: session.tenantId,
      userId: session.userId,
      subjectSpace: idpSubjectSpace(session.idpType),
      email: session.email,
      ip,
    })
  }

  await SessionStore.destroy(sessionId)
  clearAuthCookies(cookies)

  return new Response(null, { status: 204 })
}
