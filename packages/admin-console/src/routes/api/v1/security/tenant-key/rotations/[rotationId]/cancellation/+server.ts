import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { cancelTenantDataKeyRotation } from "#lib/server/data-key-rotation/cancel.ts"
import { rotationJobId } from "#lib/server/data-key-rotation/job.ts"
import { rotationJob } from "#lib/server/data-key-rotation/progress.ts"
import type { RequestHandler } from "./$types"

const CancellationBody = z.strictObject({})

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const rotationId = rotationJobId(params)
    await parseBody(request, CancellationBody)
    const rotation = await cancelTenantDataKeyRotation(auth.tenantId, rotationId, auth.userId)
    await recordConsoleChange(auth, request, 200, {
      action: "data_key_rotation_cancelled",
      resource: "tenant_data_key",
      resourceId: rotation.id,
      fields: ["status"],
      details: {
        fromVersion: rotation.fromVersion,
        toVersion: rotation.toVersion,
        keptVersion: rotation.fromVersion,
        reason: rotation.blockedReason,
      },
    })
    return Response.json({ data: rotationJob(rotation) }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
