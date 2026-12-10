import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq, lt, and, ne, or, isNull } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { INTEGRATION_AGENT_TYPE } from "#lib/server/integration-service-user.ts"
import { AGENT_STALE_THRESHOLD_MS } from "#lib/utils/agent-fleet-status.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_devices")

    const cutoff = new Date(nowMs() - AGENT_STALE_THRESHOLD_MS)

    const deleted = await db()
      .delete(agentRegistrationTable)
      .where(
        and(
          eq(agentRegistrationTable.tenantId, auth.tenantId),
          ne(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
          isNull(agentRegistrationTable.revokedAt),
          or(isNull(agentRegistrationTable.lastHeartbeatAt), lt(agentRegistrationTable.lastHeartbeatAt, cutoff)),
        ),
      )
      .returning({ id: agentRegistrationTable.id })

    await recordConsoleChange(auth, request, 200, {
      action: "cleanup",
      resource: "agent_registration",
      fields: [],
      details: {
        scope: "offline",
        cutoff: cutoff.toISOString(),
        deletedCount: deleted.length,
        deletedIds: deleted.map((row) => row.id),
      },
    })
    return Response.json({ data: { deleted: deleted.length } }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
