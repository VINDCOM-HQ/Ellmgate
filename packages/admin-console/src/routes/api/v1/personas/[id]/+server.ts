import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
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
import { EngineBuiltInAgents } from "#lib/server/engine-built-in-agents.ts"
import { PersonaAvailabilityStore } from "#lib/server/persona-availability-store.ts"
import { HarnessVersion } from "#lib/server/harness-version.ts"
import { ImprovementTargetingStore } from "#lib/server/improvement-targeting-store.ts"
import { EditionLimitGuard } from "#lib/server/edition-limit-guard.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"
import { PersonaReadView } from "#lib/server/persona-read-view.ts"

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

    const [visible] = persona ? await PersonaReadView.present(auth, [persona]) : []
    if (!visible) {
      return apiErrorResponse({ status: 404, message: "Persona not found" })
    }
    return Response.json({ data: visible })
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

    if (body.harness && EngineBuiltInAgents.isEngineBuiltIn(existing.name)) {
      return apiErrorResponse({ status: 409, message: "Built-in agents keep the harness that ships with the engine." })
    }

    if (body.name && body.name !== existing.name && EngineBuiltInAgents.isReservedName(body.name)) {
      return apiErrorResponse({ status: 409, message: "This name belongs to a built-in agent." })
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

    await PersonaAvailabilityStore.assertInTenant(auth.tenantId, body.availability)
    await PersonaDefaultGuard.assertAllowed(auth.tenantId, {
      kind: "update",
      id: personaId,
      fields: guardedFields(body),
    })

    const before = { ...existing, availability: (await PersonaAvailabilityStore.byName(auth.tenantId)).get(existing.name) }
    const { availability, harness, ...rest } = body
    const fields = harness === undefined ? rest : { ...rest, harness: HarnessVersion.settle(existing.harness, harness) }
    const updated = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      if (body.name && body.name !== existing.name && !EditionLimitState.isCustomPersona(existing.name)) {
        await EditionLimitGuard.assertCanAdd(tx, auth.tenantId, "customPersonas", [body.name])
      }
      const [row] = await tx
        .update(agentPersonaTable)
        .set({ ...fields, ...EngineBuiltInAgents.keptAsCustom(existing, body.name), updatedAt: new Date() })
        .where(and(eq(agentPersonaTable.id, personaId), eq(agentPersonaTable.tenantId, auth.tenantId)))
        .returning()
      if (!row) return undefined
      if (row.name !== existing.name) {
        await PersonaAvailabilityStore.rename(tx, auth.tenantId, existing.name, row.name)
        await ImprovementTargetingStore.renameAgent(tx, auth.tenantId, existing.name, row.name)
      }
      const stored =
        availability === undefined
          ? before.availability
          : await PersonaAvailabilityStore.write(tx, auth.tenantId, row.name, availability)
      return { ...row, availability: stored }
    })

    if (body.enabled === false) {
      await clearConsoleAssistantPersonaIfMatches(auth.tenantId, existing.name)
    }

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Persona not found" })
    }

    await recordConsoleChange(auth, request, 200, { resourceId: personaId, before, after: updated })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "personas")
    return Response.json({ data: updated })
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

    const [deleted] = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const removed = await tx
        .delete(agentPersonaTable)
        .where(and(eq(agentPersonaTable.id, personaId), eq(agentPersonaTable.tenantId, auth.tenantId)))
        .returning()
      if (removed[0]) {
        await PersonaAvailabilityStore.remove(tx, auth.tenantId, removed[0].name)
        await ImprovementTargetingStore.renameAgent(tx, auth.tenantId, removed[0].name, null)
      }
      return removed
    })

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
