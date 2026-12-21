import { z } from "zod"
import { withTenantDbTransaction } from "#db"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { apiErrorResponse, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { BuiltInAvailability } from "#lib/server/built-in-availability.ts"
import { PersonaAvailabilityStore } from "#lib/server/persona-availability-store.ts"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"
import type { RequestHandler } from "./$types"

const Body = z.strictObject({ availability: AgentPersona.Availability.nullable() })

const RESOURCE = "persona-availability"

function builtInName(raw: string | undefined): string | null {
  return BuiltInAvailability.builtInName(parseInput(AgentHarness.AgentName, raw))
}

const notABuiltIn = () => apiErrorResponse({ status: 404, message: "No built-in agent has this name" })

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const name = builtInName(params.name)
    if (!name) return notABuiltIn()
    const availability = (await PersonaAvailabilityStore.byName(auth.tenantId)).get(name) ?? null
    return Response.json({ data: { name, availability } })
  } catch (e) {
    return handleError(e)
  }
}

export const PUT: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const name = builtInName(params.name)
    if (!name) return notABuiltIn()
    const body = await parseBody(request, Body)
    if (await BuiltInAvailability.keptCopyUses(auth.tenantId, name)) {
      return apiErrorResponse({ status: 409, message: BuiltInAvailability.KEPT_COPY_MESSAGE })
    }
    await PersonaAvailabilityStore.assertInTenant(auth.tenantId, body.availability)
    const before = (await PersonaAvailabilityStore.byName(auth.tenantId)).get(name) ?? null
    const stored = await withTenantDbTransaction(auth.tenantId, (tx) =>
      PersonaAvailabilityStore.write(tx, auth.tenantId, name, body.availability),
    )
    const availability = stored ?? null
    await recordConsoleChange(auth, request, 200, {
      resource: RESOURCE,
      resourceKey: name,
      before: PersonaAvailabilityStore.recorded(before),
      after: PersonaAvailabilityStore.recorded(availability),
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "personas")
    return Response.json({ data: { name, availability } })
  } catch (e) {
    return handleError(e)
  }
}
