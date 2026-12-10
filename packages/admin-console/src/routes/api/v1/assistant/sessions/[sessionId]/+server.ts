import type { RequestEvent } from "@sveltejs/kit"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { chatSessionTable } from "#schema"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { NO_STORE, requireAssistantSession } from "#lib/server/assistant-route.ts"
import { isAssistantTurnActive } from "#lib/server/assistant-turns.ts"
import { toAssistantSession } from "#lib/server/assistant-wire.ts"

const RenameBody = z.strictObject({
  title: z.string().trim().min(1).max(80),
})

export const GET = async ({ params, request }: RequestEvent) => {
  try {
    const { session } = await requireAssistantSession(request, params)
    return Response.json({ data: toAssistantSession(session) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH = async ({ params, request }: RequestEvent) => {
  try {
    const { auth, userId, session } = await requireAssistantSession(request, params)
    const body = await parseBody(request, RenameBody)
    const [row] = await db()
      .update(chatSessionTable)
      .set({ title: body.title })
      .where(
        and(
          eq(chatSessionTable.id, session.id),
          eq(chatSessionTable.tenantId, auth.tenantId),
          eq(chatSessionTable.userId, userId),
        ),
      )
      .returning()
    if (!row) throw new ApiError(404, "Session not found", "not_found")
    return Response.json({ data: toAssistantSession(row) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE = async ({ params, request }: RequestEvent) => {
  try {
    const { auth, userId, session } = await requireAssistantSession(request, params)
    if (await isAssistantTurnActive({ tenantId: auth.tenantId, userId, sessionId: session.id })) {
      throw new ApiError(409, "Another assistant turn is running in this session", "session_busy", {
        details: { sessionId: session.id },
      })
    }
    await db()
      .delete(chatSessionTable)
      .where(
        and(
          eq(chatSessionTable.id, session.id),
          eq(chatSessionTable.tenantId, auth.tenantId),
          eq(chatSessionTable.userId, userId),
        ),
      )
    return new Response(null, { status: 204, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
