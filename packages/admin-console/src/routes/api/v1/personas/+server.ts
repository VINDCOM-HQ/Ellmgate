import { and, eq } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { agentPersonaTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { apiErrorResponse, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { RequestHandler } from "./$types"
import { PersonaInput } from "#lib/server/persona-input.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { EditionLimitGuard } from "#lib/server/edition-limit-guard.ts"
import { EngineBuiltInAgents } from "#lib/server/engine-built-in-agents.ts"
import { PersonaAvailabilityStore } from "#lib/server/persona-availability-store.ts"
import { HarnessVersion } from "#lib/server/harness-version.ts"
import { PersonaReadView } from "#lib/server/persona-read-view.ts"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const personas = await db().select().from(agentPersonaTable).where(eq(agentPersonaTable.tenantId, auth.tenantId))
    return Response.json({ data: await PersonaReadView.present(auth, personas) })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, PersonaInput.Create)
    return await createdOnce("personas", request, auth, body, async () => {
      if (EngineBuiltInAgents.isReservedName(body.name)) {
        return apiErrorResponse({ status: 409, message: "This name belongs to a built-in agent." })
      }
      if (body.harness !== undefined && EngineBuiltInAgents.isEngineBuiltIn(body.name)) {
        return apiErrorResponse({ status: 409, message: "Built-in agents keep the harness that ships with the engine." })
      }
      await PersonaAvailabilityStore.assertInTenant(auth.tenantId, body.availability)
      const [duplicate] = await db()
        .select({ id: agentPersonaTable.id })
        .from(agentPersonaTable)
        .where(and(eq(agentPersonaTable.tenantId, auth.tenantId), eq(agentPersonaTable.name, body.name)))
        .limit(1)
      if (duplicate) {
        return apiErrorResponse({ status: 409, message: "A persona with this name already exists" })
      }

      const persona = await withTenantDbTransaction(auth.tenantId, async (tx) => {
        await EditionLimitGuard.assertCanAdd(tx, auth.tenantId, "customPersonas", [body.name])
        const [inserted] = await tx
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
            harness: HarnessVersion.settle(null, body.harness) ?? null,
            enabled: body.enabled,
          })
          .returning()
        const availability =
          body.availability === undefined
            ? undefined
            : await PersonaAvailabilityStore.write(tx, auth.tenantId, body.name, body.availability)
        if (!inserted) throw new Error("The persona insert returned no row")
        return { ...inserted, availability }
      })

      await recordConsoleChange(auth, request, 201, { resourceId: persona.id, before: null, after: persona })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "personas")
      return createdResponse(request, persona.id, { data: persona })
    })
  } catch (e) {
    return handleError(e)
  }
}
