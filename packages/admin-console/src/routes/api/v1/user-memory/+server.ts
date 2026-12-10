import { z } from "zod"
import { requireAuth } from "#lib/server/auth.ts"
import { createdResponse, parseBody, parseInput, handleError, ApiError } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { Page } from "@vindcom/platform-core/http/page"
import { MemoryService } from "#lib/server/memory-service.ts"
import { userMemoryOwnerId } from "#lib/server/user-memory-owner.ts"
import { UserMemory } from "@vindcom/platform-core/schemas/user-memory"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const ListQuery = z.strictObject({ ...Page.queryShape({ defaultLimit: 100, maxLimit: 500 }) })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAuth(request)
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))

    const ownerId = await userMemoryOwnerId(auth)

    if (!ownerId) return pageResponse({ data: [], nextCursor: null })

    const memories = await MemoryService.listMemories(auth.tenantId, ownerId)
    return pageResponse(
      paginate(memories, query, {
        kind: "user-memory",
        key: (memory) => [-Date.parse(memory.createdAt), memory.id],
      }),
    )
  } catch (error) {
    return handleError(error)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const body = await parseBody(request, UserMemory.Create)
    return await createdOnce("user-memory", request, auth, body, async () => {
      const ownerId = await userMemoryOwnerId(auth)

      if (!ownerId) throw new ApiError(404, "User not provisioned")

      const id = await MemoryService.ingestMemory(auth.tenantId, ownerId, {
        ...body,
        source: "explicit",
      })

      await recordConsoleChange(auth, request, 201, {
        resource: "user_memory",
        resourceId: id,
        action: "memory.create",
        before: null,
        after: { ...body, source: "explicit" },
        details: { contentLength: body.content.length },
      })

      return createdResponse(request, id, { data: { id } })
    })
  } catch (error) {
    return handleError(error)
  }
}

export const DELETE: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)

    const ownerId = await userMemoryOwnerId(auth)

    if (!ownerId) return new Response(null, { status: 204 })

    const existing = await MemoryService.listMemories(auth.tenantId, ownerId)
    await MemoryService.clearMemories(auth.tenantId, ownerId)
    await recordConsoleChange(auth, request, 204, {
      resource: "user_memory",
      resourceId: ownerId,
      action: "memory.clear",
      fields: ["memories"],
      details: { clearedCount: existing.length },
    })
    return new Response(null, { status: 204 })
  } catch (error) {
    return handleError(error)
  }
}
