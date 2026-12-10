import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { clearConsoleAssistantPersonaIfMatches } from "#lib/server/assistant-persona.ts"
import type { RequestHandler } from "./$types"
import { PersonaInput } from "#lib/server/persona-input.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { PersonaDefaultGuard } from "#lib/server/persona-default-guard.ts"
import { BuiltInPersonaSeeds } from "#lib/server/built-in-persona-seeds.ts"

const PersonaId = z.string().uuid()

function guardedFields(body: PersonaInput.Update): PersonaDefaultGuard.Fields {
  return {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.mode !== undefined ? { mode: body.mode } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
    ...(body.hidden !== undefined ? { hidden: body.hidden } : {}),
  }
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const personaId = parseInput(PersonaId, params.id)
    const [persona] = await db()
      .select()
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.id, personaId), eq(agentPersonaTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!persona) {
      return apiErrorResponse({ status: 404, message: "Persona not found" })
    }
    return Response.json({ data: persona })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const personaId = parseInput(PersonaId, params.id)
    const body = await parseBody(request, PersonaInput.Update)

    const [existing] = await db()
      .select()
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.id, personaId), eq(agentPersonaTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!existing) {
      return apiErrorResponse({ status: 404, message: "Persona not found" })
    }

    if (body.name && body.name !== existing.name && BuiltInPersonaSeeds.isBuiltIn(existing.name)) {
      return apiErrorResponse({ status: 409, message: "Built-in agents cannot be renamed." })
    }

    if (body.name && body.name !== existing.name) {
      const [duplicate] = await db()
        .select({ id: agentPersonaTable.id })
        .from(agentPersonaTable)
        .where(and(eq(agentPersonaTable.tenantId, auth.tenantId), eq(agentPersonaTable.name, body.name)))
        .limit(1)
      if (duplicate) {
        return apiErrorResponse({ status: 409, message: "A persona with this name already exists" })
      }
    }

    const mergedStrategy = body.modelStrategy ?? existing.modelStrategy
    const mergedModel = body.model !== undefined ? body.model : existing.model
    if (mergedStrategy === "fixed" && !mergedModel) {
      throw validationError("model", "Model is required when model strategy is 'fixed'")
    }
    const mergedRules = body.routingRules ?? (existing.routingRules as unknown[]) ?? []
    if (mergedStrategy === "routed" && mergedRules.length === 0) {
      throw validationError("routingRules", "At least one routing rule is required when model strategy is 'routed'")
    }

    await PersonaDefaultGuard.assertAllowed(auth.tenantId, {
      kind: "update",
      id: personaId,
      fields: guardedFields(body),
    })

    const [updated] = await db()
      .update(agentPersonaTable)
      .set(body)
      .where(and(eq(agentPersonaTable.id, personaId), eq(agentPersonaTable.tenantId, auth.tenantId)))
      .returning()

    if (body.enabled === false) {
      await clearConsoleAssistantPersonaIfMatches(auth.tenantId, existing.name)
    }

    await recordConsoleChange(auth, request, 200, { resourceId: personaId, before: existing, after: updated ?? null })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "personas")
    return Response.json({ data: updated! })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const personaId = parseInput(PersonaId, params.id)
    const [existing] = await db()
      .select({ name: agentPersonaTable.name })
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.id, personaId), eq(agentPersonaTable.tenantId, auth.tenantId)))
      .limit(1)
    if (!existing) {
      return apiErrorResponse({ status: 404, message: "Persona not found" })
    }
    if (BuiltInPersonaSeeds.isBuiltIn(existing.name)) {
      return apiErrorResponse({
        status: 409,
        message: "Built-in agents cannot be deleted. Switch them off under Built-in agents instead.",
      })
    }
    await PersonaDefaultGuard.assertAllowed(auth.tenantId, { kind: "delete", id: personaId })

    const [deleted] = await db()
      .delete(agentPersonaTable)
      .where(and(eq(agentPersonaTable.id, personaId), eq(agentPersonaTable.tenantId, auth.tenantId)))
      .returning()

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Persona not found" })
    }

    await clearConsoleAssistantPersonaIfMatches(auth.tenantId, deleted.name)

    await recordConsoleChange(auth, request, 204, { resourceId: deleted.id, before: deleted, after: null })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "personas")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
