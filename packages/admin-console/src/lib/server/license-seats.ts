import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, gte, isNull, ne, sql } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable } from "#schema"
import { INTEGRATION_AGENT_TYPE } from "#lib/server/integration-service-user.ts"

export const SEAT_ACTIVITY_WINDOW_MS = 48 * 60 * 60 * 1000

export function seatActivityCutoff(): Date {
  return new Date(nowMs() - SEAT_ACTIVITY_WINDOW_MS)
}

export function activeSeatFilter(tenantId: string) {
  return and(
    eq(agentRegistrationTable.tenantId, tenantId),
    ne(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
    isNull(agentRegistrationTable.revokedAt),
    gte(agentRegistrationTable.lastHeartbeatAt, seatActivityCutoff()),
  )
}

export async function countActiveSeats(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({
      count: sql<number>`COUNT(DISTINCT ${agentRegistrationTable.userId})`.as("count"),
    })
    .from(agentRegistrationTable)
    .where(activeSeatFilter(tenantId))
  return Number(row?.count ?? 0)
}
