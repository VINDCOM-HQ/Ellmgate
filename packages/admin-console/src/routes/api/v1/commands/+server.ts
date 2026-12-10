import { eq } from "drizzle-orm"
import { db } from "#db"
import { managedCommandTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { CommandInput } from "#lib/server/command-input.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const commands = await db()
      .select()
      .from(managedCommandTable)
      .where(eq(managedCommandTable.tenantId, auth.tenantId))
    return Response.json({ data: commands })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, CommandInput.Create)
    return await createdOnce("commands", request, auth, body, async () => {
      const [command] = await db()
        .insert(managedCommandTable)
        .values({
          tenantId: auth.tenantId,
          name: body.name,
          template: body.template,
          description: body.description,
          agent: body.agent,
          model: body.model,
          subtask: body.subtask,
        })
        .returning()

      await recordConsoleChange(auth, request, 201, { resourceId: command.id, before: null, after: command })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "commands")
      return createdResponse(request, command.id, { data: command })
    })
  } catch (e) {
    return handleError(e)
  }
}
