import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { managedCommandTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const createCommandSchema = z
  .object({
    name: z.string().min(1).max(128),
    template: z.string().min(1),
    description: z.string().max(512).optional(),
    agent: z.string().max(128).optional(),
    model: z.string().max(255).optional(),
    subtask: z.boolean().optional(),
  })
  .strict()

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
    const body = await parseBody(request, createCommandSchema)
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

      await auditLog(auth, request, 201)
      ConfigPublisher.publishConfigChanged(auth.tenantId, "commands")
      return createdResponse(request, command.id, { data: command })
    })
  } catch (e) {
    return handleError(e)
  }
}
