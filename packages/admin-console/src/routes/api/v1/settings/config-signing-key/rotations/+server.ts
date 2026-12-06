import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, parseBody, apiErrorResponse } from "#lib/server/api-utils.ts"
import {
  ConfigSigningKeyRotationError,
  listConfigSigningKeys,
  prepareRotation,
} from "#lib/server/config-signing-keys.ts"
import type { RequestHandler } from "./$types"

const StepRequest = z.strictObject({})

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    await parseBody(request, StepRequest)
    const row = await prepareRotation(auth.tenantId)
    await auditLog(auth, request, 200, {
      resource: "config_signing_key",
      action: "config_signing_key.rotation_prepared",
      details: { kid: row.kid },
    })
    return Response.json(
      { data: await listConfigSigningKeys(auth.tenantId) },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    if (e instanceof ConfigSigningKeyRotationError) {
      return apiErrorResponse({ status: 409, code: e.code, message: "No prepared key to promote" })
    }
    return handleError(e)
  }
}
