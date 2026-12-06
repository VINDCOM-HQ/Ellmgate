import { z } from "zod"
import { requireAuth } from "#lib/server/auth.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { MemoryService } from "#lib/server/memory-service.ts"
import { userMemoryOwnerId } from "#lib/server/user-memory-owner.ts"
import type { RequestHandler } from "./$types"

const ItemParams = z.strictObject({ id: z.uuid() })

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const { id } = parseInput(ItemParams, params)
    const ownerId = await userMemoryOwnerId(auth)
    const memory = ownerId ? await MemoryService.getMemory(auth.tenantId, ownerId, id) : null
    if (!memory) throw new ApiError(404, "Memory not found", "not_found")
    return Response.json({ data: memory })
  } catch (error) {
    return handleError(error)
  }
}
