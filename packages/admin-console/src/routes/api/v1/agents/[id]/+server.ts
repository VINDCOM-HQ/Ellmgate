import { eq, and, isNull } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable, userTable } from "#schema"
import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { FLEET_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseInput, ApiError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { isIntegrationAgentType } from "#lib/server/integration-service-user.ts"
import type { RequestHandler } from "./$types"
import { integrationPrincipalManaged } from "#lib/server/principal-refusals.ts"

const agentIdSchema = z.string().uuid()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, FLEET_VIEW_PERMISSIONS)
    const agentId = parseInput(agentIdSchema, params.id)

    const [agent] = await db()
      .select({
        id: agentRegistrationTable.id,
        userId: agentRegistrationTable.userId,
        userEmail: userTable.email,
        userDisplayName: userTable.displayName,
        hostname: agentRegistrationTable.hostname,
        agentVersion: agentRegistrationTable.agentVersion,
        agentType: agentRegistrationTable.agentType,
        lastHeartbeatAt: agentRegistrationTable.lastHeartbeatAt,
        revokedAt: agentRegistrationTable.revokedAt,
        createdAt: agentRegistrationTable.createdAt,
        updatedAt: agentRegistrationTable.updatedAt,
      })
      .from(agentRegistrationTable)
      .leftJoin(userTable, eq(agentRegistrationTable.userId, userTable.id))
      .where(and(eq(agentRegistrationTable.id, agentId), eq(agentRegistrationTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!agent) {
      return apiErrorResponse({ status: 404, message: "Agent not found" })
    }
    return Response.json({ data: agent })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_devices")
    const agentId = parseInput(agentIdSchema, params.id)

    const [existing] = await db()
      .select({
        agentType: agentRegistrationTable.agentType,
        userId: agentRegistrationTable.userId,
        revokedAt: agentRegistrationTable.revokedAt,
      })
      .from(agentRegistrationTable)
      .where(and(eq(agentRegistrationTable.id, agentId), eq(agentRegistrationTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!existing) {
      return apiErrorResponse({ status: 404, message: "Agent not found" })
    }

    if (isIntegrationAgentType(existing.agentType)) {
      throw integrationPrincipalManaged()
    }

    if (existing.revokedAt) {
      throw new ApiError(409, "Restore this revoked registration before cleaning it up")
    }

    const [deleted] = await db()
      .delete(agentRegistrationTable)
      .where(
        and(
          eq(agentRegistrationTable.id, agentId),
          eq(agentRegistrationTable.tenantId, auth.tenantId),
          isNull(agentRegistrationTable.revokedAt),
        ),
      )
      .returning()

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Agent not found" })
    }

    await recordConsoleChange(auth, request, 204, {
      action: "cleanup",
      resource: "agent_registration",
      resourceId: agentId,
      before: deleted,
      after: null,
      details: { userId: existing.userId, agentType: existing.agentType },
    })
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
