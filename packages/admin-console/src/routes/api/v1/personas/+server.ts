import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { apiErrorResponse, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { RequestHandler } from "./$types"
import { PersonaInput } from "#lib/server/persona-input.ts"
import { createdOnce } from "#lib/server/created-once.ts"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const personas = await db().select().from(agentPersonaTable).where(eq(agentPersonaTable.tenantId, auth.tenantId))
    return Response.json({ data: personas })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, PersonaInput.Create)
    return await createdOnce("personas", request, auth, body, async () => {
      const [duplicate] = await db()
        .select({ id: agentPersonaTable.id })
        .from(agentPersonaTable)
        .where(and(eq(agentPersonaTable.tenantId, auth.tenantId), eq(agentPersonaTable.name, body.name)))
        .limit(1)
      if (duplicate) {
        return apiErrorResponse({ status: 409, message: "A persona with this name already exists" })
      }

      const [persona] = await db()
        .insert(agentPersonaTable)
        .values({
          tenantId: auth.tenantId,
          name: body.name,
          description: body.description,
          specialty: body.specialty,
          mode: body.mode,
          prompt: body.prompt,
          color: body.color,
          hidden: body.hidden,
          modelStrategy: body.modelStrategy,
          model: body.model ?? null,
          routingRules: body.routingRules,
          permission: body.permission,
          enabled: body.enabled,
        })
        .returning()

      await recordConsoleChange(auth, request, 201, { resourceId: persona.id, before: null, after: persona })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "personas")
      return createdResponse(request, persona.id, { data: persona })
    })
  } catch (e) {
    return handleError(e)
  }
}
