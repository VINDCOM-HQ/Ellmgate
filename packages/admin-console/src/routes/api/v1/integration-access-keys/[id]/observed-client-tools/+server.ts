import { z } from "zod"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { listObservedClientTools } from "#lib/server/integration-observed-client-tools.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const keyId = parseInput(z.uuid(), params.id)
    const data = await listObservedClientTools(auth.tenantId, keyId)
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
