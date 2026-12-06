import { z } from "zod"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { adminMutation } from "#lib/server/enrollment/admin-route.ts"
import { setActivationUserKeyCap } from "#lib/server/enrollment/user-key-admin.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

const ActivationId = z.string().uuid()

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const context = await adminMutation(request)
    if (context instanceof Response) return context
    const id = parseInput(ActivationId, params.id)
    const body = await parseBody(request, EnrollmentUserKeyAdmin.CapOverride)
    const result = await setActivationUserKeyCap({
      tenantId: context.auth.tenantId,
      activationId: id,
      cap: body.cap,
      actor: context.actorRef,
    })
    if (!result) throw new ApiError(404, "Activation not found")
    return Response.json({ data: { id, cap: result.cap, previous: result.previous } }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
