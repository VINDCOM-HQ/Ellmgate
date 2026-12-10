import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { listActivations } from "#lib/server/enrollment/activation-read.ts"
import { toTokenInfo } from "#lib/server/enrollment/token-service.ts"
import {
  deleteEnrollmentToken,
  findManagedToken,
  tokenDeviceCount,
  type DeleteTokenOutcome,
} from "#lib/server/enrollment/token-lifecycle.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

const TokenId = z.string().uuid()

const ACTIVE_REFUSAL: EnrollmentToken.DeleteRefusal = "enrollment_token_active"
const DEVICES_REFUSAL: EnrollmentToken.DeleteRefusal = "enrollment_token_has_devices"

function refusalFor(outcome: Exclude<DeleteTokenOutcome, { kind: "deleted" }>): ApiError {
  switch (outcome.kind) {
    case "not_found":
      return new ApiError(404, "Enrollment token not found")
    case "active":
      return new ApiError(409, "Revoke this enrolment token before deleting it", ACTIVE_REFUSAL)
    case "has_devices":
      return new ApiError(409, "This enrolment token enrolled devices and is kept as their record", DEVICES_REFUSAL)
  }
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const id = parseInput(TokenId, params.id)
    const token = await findManagedToken(auth.tenantId, id)
    if (!token) throw new ApiError(404, "Enrollment token not found")
    const [activations, deviceCount] = await Promise.all([
      listActivations(auth.tenantId, { tokenId: id, limit: 500 }),
      tokenDeviceCount(auth.tenantId, id),
    ])
    return Response.json({ data: { ...toTokenInfo(token, deviceCount), activations } }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    if (auth.session) validateCsrf(request, auth.session)
    const id = parseInput(TokenId, params.id)
    const outcome = await deleteEnrollmentToken({ tenantId: auth.tenantId, id, now: new Date(nowMs()) })
    if (outcome.kind !== "deleted") throw refusalFor(outcome)
    await recordConsoleChange(auth, request, 204, {
      action: "enrollment_token_delete",
      resource: "enrollment_token",
      resourceId: id,
      before: outcome.row,
      after: null,
      details: { tokenClass: outcome.row.tokenClass, revoked: outcome.row.revoked },
    })
    return new Response(null, { status: 204, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
