import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, isNotNull, isNull } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { agentRegistrationTable } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError, parseInput } from "#lib/server/api-utils.ts"
import { isIntegrationAgentType } from "#lib/server/integration-service-user.ts"
import { isUuidString } from "#lib/server/idp-directory.ts"
import type { RequestHandler } from "./$types"
import { integrationPrincipalManaged } from "#lib/server/principal-refusals.ts"

const agentIdSchema = z.string().uuid()

type Registration = { id: string; userId: string; agentType: string; revokedAt: Date | null; revokedBy: string | null }

async function loadRegistration(tenantId: string, agentId: string): Promise<Registration> {
  const [registration] = await db()
    .select({
      id: agentRegistrationTable.id,
      userId: agentRegistrationTable.userId,
      agentType: agentRegistrationTable.agentType,
      revokedAt: agentRegistrationTable.revokedAt,
      revokedBy: agentRegistrationTable.revokedBy,
    })
    .from(agentRegistrationTable)
    .where(and(eq(agentRegistrationTable.id, agentId), eq(agentRegistrationTable.tenantId, tenantId)))
    .limit(1)
  if (!registration) throw new ApiError(404, "Agent not found")
  if (isIntegrationAgentType(registration.agentType)) throw integrationPrincipalManaged()
  return registration
}

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    if (auth.session) validateCsrf(request, auth.session)
    const agentId = parseInput(agentIdSchema, params.id)
    const registration = await loadRegistration(auth.tenantId, agentId)
    if (registration.revokedAt) {
      return Response.json({ data: { id: agentId, revokedAt: registration.revokedAt.toISOString() } })
    }

    const revokedAt = new Date(nowMs())
    const revokedBy = isUuidString(auth.userId) ? auth.userId : null
    const [updated] = await db()
      .update(agentRegistrationTable)
      .set({ revokedAt, revokedBy })
      .where(
        and(
          eq(agentRegistrationTable.id, agentId),
          eq(agentRegistrationTable.tenantId, auth.tenantId),
          isNull(agentRegistrationTable.revokedAt),
        ),
      )
      .returning({ revokedAt: agentRegistrationTable.revokedAt })

    await recordConsoleChange(auth, request, 200, {
      action: "revoke",
      resource: "agent_registration",
      resourceId: agentId,
      before: registration,
      after: { ...registration, revokedAt: updated?.revokedAt ?? revokedAt, revokedBy },
      fields: ["revokedAt"],
      details: { userId: registration.userId, agentType: registration.agentType },
    })
    return Response.json({ data: { id: agentId, revokedAt: (updated?.revokedAt ?? revokedAt).toISOString() } })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    if (auth.session) validateCsrf(request, auth.session)
    const agentId = parseInput(agentIdSchema, params.id)
    const registration = await loadRegistration(auth.tenantId, agentId)
    if (!registration.revokedAt) {
      return new Response(null, { status: 204 })
    }

    await db()
      .update(agentRegistrationTable)
      .set({ revokedAt: null, revokedBy: null })
      .where(
        and(
          eq(agentRegistrationTable.id, agentId),
          eq(agentRegistrationTable.tenantId, auth.tenantId),
          isNotNull(agentRegistrationTable.revokedAt),
        ),
      )

    await recordConsoleChange(auth, request, 204, {
      action: "restore",
      resource: "agent_registration",
      resourceId: agentId,
      before: registration,
      after: { ...registration, revokedAt: null, revokedBy: null },
      fields: ["revokedAt"],
      details: { userId: registration.userId, agentType: registration.agentType },
    })
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
