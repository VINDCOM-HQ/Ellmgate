import { z } from "zod"
import { requirePermission } from "#lib/server/department-auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { getUsageAdjustment } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"

const ItemParams = z.strictObject({ id: z.uuid() })

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requirePermission(request, "manage_departments")
    const { id } = parseInput(ItemParams, params)
    const adjustment = await getUsageAdjustment(auth.tenantId, id)
    if (!adjustment) throw new ApiError(404, "Usage adjustment not found", "not_found")
    return Response.json({ data: adjustment })
  } catch (e) {
    return handleError(e)
  }
}
