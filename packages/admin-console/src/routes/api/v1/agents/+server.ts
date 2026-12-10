import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq, desc } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { agentRegistrationTable, integrationAccessKeyTable, userTable } from "#schema"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { FLEET_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { Page } from "@vindcom/platform-core/http/page"
import { z } from "zod"
import { agentHeartbeatStatus } from "#lib/utils/agent-fleet-status.ts"
import { AgentUpdateStatus } from "#lib/agent-update-status.ts"
import { consoleBaseline } from "#lib/server/agent-update-status.ts"
import { recentCompatibilitySignals } from "#lib/server/client-compatibility-signals.ts"
import { rateRegistration } from "#lib/server/fleet-compatibility.ts"
import type { RequestHandler } from "./$types"

const ListQuery = z.strictObject({
  ...Page.queryShape({ defaultLimit: 200, maxLimit: 500 }),
  updateStatus: AgentUpdateStatus.optional(),
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, FLEET_VIEW_PERMISSIONS)
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))

    const agents = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select({
          id: agentRegistrationTable.id,
          userId: agentRegistrationTable.userId,
          enrollmentActivationId: agentRegistrationTable.enrollmentActivationId,
          userEmail: userTable.email,
          userDisplayName: userTable.displayName,
          hostname: agentRegistrationTable.hostname,
          agentVersion: agentRegistrationTable.agentVersion,
          engineVersion: agentRegistrationTable.engineVersion,
          configStatus: agentRegistrationTable.configStatus,
          configContract: agentRegistrationTable.configContract,
          agentType: agentRegistrationTable.agentType,
          sessionCount: agentRegistrationTable.sessionCount,
          uptimeSeconds: agentRegistrationTable.uptimeSeconds,
          machineUpn: agentRegistrationTable.machineUpn,
          upnMismatch: agentRegistrationTable.upnMismatch,
          lastHeartbeatAt: agentRegistrationTable.lastHeartbeatAt,
          revokedAt: agentRegistrationTable.revokedAt,
          createdAt: agentRegistrationTable.createdAt,
          integrationKeyId: integrationAccessKeyTable.id,
          integrationLabel: integrationAccessKeyTable.label,
        })
        .from(agentRegistrationTable)
        .leftJoin(userTable, eq(agentRegistrationTable.userId, userTable.id))
        .leftJoin(
          integrationAccessKeyTable,
          eq(integrationAccessKeyTable.agentRegistrationId, agentRegistrationTable.id),
        )
        .where(eq(agentRegistrationTable.tenantId, auth.tenantId))
        .orderBy(desc(agentRegistrationTable.lastHeartbeatAt)),
    )

    const now = nowMs()
    const baseline = consoleBaseline()
    const signals = await recentCompatibilitySignals(auth.tenantId, new Date(now))
    const enriched = agents
      .map((agent) => {
        const reported = {
          userId: agent.userId,
          agentType: agent.agentType,
          agentVersion: agent.agentVersion ?? null,
          engineVersion: agent.engineVersion ?? null,
          configStatus: agent.configStatus ?? null,
          configContract: agent.configContract ?? null,
        }
        return {
          ...agent,
          ...reported,
          status: agentHeartbeatStatus(agent.lastHeartbeatAt, now),
          isOnline: agentHeartbeatStatus(agent.lastHeartbeatAt, now) === "online",
          updateStatus: rateRegistration(reported, signals, baseline),
        }
      })
      .filter((agent) => query.updateStatus === undefined || agent.updateStatus === query.updateStatus)

    return pageResponse(
      paginate(enriched, query, {
        kind: "agents",
        key: (agent) => [-(new Date(agent.createdAt).getTime() || 0), agent.id],
      }),
    )
  } catch (e) {
    return handleError(e)
  }
}
