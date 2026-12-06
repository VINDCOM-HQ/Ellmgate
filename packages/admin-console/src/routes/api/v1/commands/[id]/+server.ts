import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { managedCommandTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { RequestHandler } from "./$types"

const CommandId = z.string().uuid()

const updateCommandSchema = z
  .object({
    name: z.string().min(1).max(128),
    template: z.string().min(1),
    description: z.string().max(512).optional(),
    agent: z.string().max(128).optional(),
    model: z.string().max(255).optional(),
    subtask: z.boolean(),
  })
  .partial()
  .strict()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const id = parseInput(CommandId, params.id)
    const [command] = await db()
      .select()
      .from(managedCommandTable)
      .where(and(eq(managedCommandTable.id, id), eq(managedCommandTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!command) {
      return apiErrorResponse({ status: 404, message: "Command not found" })
    }
    return Response.json({ data: command })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(CommandId, params.id)
    const body = await parseBody(request, updateCommandSchema)

    const [updated] = await db()
      .update(managedCommandTable)
      .set(body)
      .where(and(eq(managedCommandTable.id, id), eq(managedCommandTable.tenantId, auth.tenantId)))
      .returning()

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Command not found" })
    }

    await auditLog(auth, request, 200)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "commands")
    return Response.json({ data: updated })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(CommandId, params.id)

    const [deleted] = await db()
      .delete(managedCommandTable)
      .where(and(eq(managedCommandTable.id, id), eq(managedCommandTable.tenantId, auth.tenantId)))
      .returning()

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Command not found" })
    }

    await auditLog(auth, request, 204)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "commands")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
