import { and, eq } from "drizzle-orm"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { db } from "#db"
import { agentPersonaTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, ApiError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { assertPersonaNotConsoleAssistant } from "#lib/server/assistant-persona.ts"
import { GATEWAY_PERSONA_COLUMNS, toGatewayPersona } from "#lib/server/gateway-personas.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()
    const personaId = params.personaId
    if (!isUuid(personaId)) {
      throw validationError("personaId", "Must be a UUID")
    }

    const [persona] = await db()
      .select(GATEWAY_PERSONA_COLUMNS)
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.id, personaId)))
      .limit(1)

    if (!persona) {
      throw new ApiError(404, "persona not found")
    }

    await assertPersonaNotConsoleAssistant(tenantId, persona.name)

    const paused = await EditionLimitState.pausedPersonaIds(tenantId)
    const [effective] = EditionLimitState.withEffectiveEnabled([persona], paused)
    return internalData("gateway.personas.byId", toGatewayPersona(effective ?? persona))
  } catch (e) {
    return handleError(e)
  }
}

function isUuid(value: string | undefined): value is string {
  if (!value) return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
