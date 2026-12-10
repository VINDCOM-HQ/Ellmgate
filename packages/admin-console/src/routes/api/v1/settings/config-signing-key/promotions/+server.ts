import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody, apiErrorResponse } from "#lib/server/api-utils.ts"
import {
  ConfigSigningKeyRotationError,
  listConfigSigningKeys,
  promoteRotation,
} from "#lib/server/config-signing-keys.ts"
import type { RequestHandler } from "./$types"

const StepRequest = z.strictObject({})

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    await parseBody(request, StepRequest)
    const row = await promoteRotation(auth.tenantId)
    await recordConsoleChange(auth, request, 200, {
      resource: "config_signing_key",
      resourceId: row.id,
      resourceKey: row.kid,
      action: "config_signing_key.rotation_promoted",
      fields: ["status", "activatedAt"],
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
