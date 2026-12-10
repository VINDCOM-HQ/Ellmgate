import z from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { effectiveFor } from "#lib/server/elevated-execution/effective.ts"
import { NO_STORE } from "#lib/server/elevated-execution/http.ts"
import type { RequestHandler } from "./$types"

const Query = z.strictObject({ userId: z.string().uuid(), activationId: z.string().uuid() })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const query = parseInput(Query, Object.fromEntries(url.searchParams))
    const result = await effectiveFor(auth.tenantId, query.userId.toLowerCase(), query.activationId.toLowerCase())
    return Response.json({ data: result }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
