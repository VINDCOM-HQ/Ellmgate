import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import {
  ROTATION_JOB_STREAM_HEADERS,
  loadRotationJob,
  rotationJobId,
  rotationJobStream,
  wantsEventStream,
} from "#lib/server/data-key-rotation/job.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    const rotationId = rotationJobId(params)
    const job = await loadRotationJob(auth.tenantId, rotationId)
    if (!wantsEventStream(request)) {
      return Response.json({ data: job }, { headers: { "Cache-Control": "no-store" } })
    }
    return new Response(
      rotationJobStream(() => loadRotationJob(auth.tenantId, rotationId), request.signal),
      { headers: ROTATION_JOB_STREAM_HEADERS },
    )
  } catch (e) {
    return handleError(e)
  }
}
