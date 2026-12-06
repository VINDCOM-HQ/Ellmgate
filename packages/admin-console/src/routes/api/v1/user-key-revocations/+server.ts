import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { adminMutation } from "#lib/server/enrollment/admin-route.ts"
import { userInTenant } from "#lib/server/enrollment/user-key-admin.ts"
import { revokeUserKeysForUser } from "#lib/server/enrollment/user-key-revocation.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const context = await adminMutation(request)
    if (context instanceof Response) return context
    const body = await parseBody(request, EnrollmentUserKeyAdmin.RevokeForUser)
    if (!(await userInTenant(context.auth.tenantId, body.userId))) throw new ApiError(404, "User not found")
    const revoked = await revokeUserKeysForUser({
      tenantId: context.auth.tenantId,
      userId: body.userId,
      reason: "admin",
      actor: context.actorRef,
    })
    return Response.json({ data: { scope: "user", userId: body.userId, revoked } }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
