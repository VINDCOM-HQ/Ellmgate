import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { startTenantDataKeyRotation } from "#lib/server/data-key-rotation/start.ts"
import { kickDataKeyRotation } from "#lib/server/data-key-rotation/scheduler.ts"
import { rotationJob, rotationJobPath } from "#lib/server/data-key-rotation/progress.ts"
import type { RequestHandler } from "./$types"

const RotationBody = z.strictObject({})

const ROUTE_ID = "security-tenant-key-rotations"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const body = await parseBody(request, RotationBody)
    return await createdOnce(ROUTE_ID, request, auth, body, async () => {
      const rotation = await startTenantDataKeyRotation(auth.tenantId, auth.userId)
      await recordConsoleChange(auth, request, 202, {
        action: "data_key_rotation_started",
        resource: "tenant_data_key",
        resourceId: rotation.id,
        fields: ["dataKey"],
        details: { fromVersion: rotation.fromVersion, toVersion: rotation.toVersion },
      })
      kickDataKeyRotation(rotation.id)
      return Response.json(
        { data: rotationJob(rotation) },
        { status: 202, headers: { "Cache-Control": "no-store", Location: rotationJobPath(rotation.id) } },
      )
    })
  } catch (e) {
    return handleError(e)
  }
}
