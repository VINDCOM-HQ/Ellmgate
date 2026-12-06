import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { getMergedPermissionFlags, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"

export type AgentUsageScope = { kind: "all" } | { kind: "departments"; departmentIds: string[] }

const TENANT_WIDE_USAGE_FLAGS = ["view_all_usage", "manage_departments"] as const

export async function resolveAgentUsageScope(auth: AuthContext, agentId: string): Promise<AgentUsageScope> {
  const [agent] = await db()
    .select({ userId: agentRegistrationTable.userId })
    .from(agentRegistrationTable)
    .where(and(eq(agentRegistrationTable.id, agentId), eq(agentRegistrationTable.tenantId, auth.tenantId)))
    .limit(1)
  if (!agent) throw new ApiError(404, "Agent not found")

  const flags = await getMergedPermissionFlags(auth)
  if (TENANT_WIDE_USAGE_FLAGS.some((flag) => flags[flag] === true)) return { kind: "all" }

  const actorUserId = await resolveActorUserId(auth)
  if (actorUserId && agent.userId === actorUserId) return { kind: "all" }

  if (flags.view_department_usage !== true) throw new ApiError(403, "Insufficient permissions")
  const departmentIds = await resolveAllowedDepartmentIds(auth)
  return departmentIds ? { kind: "departments", departmentIds } : { kind: "all" }
}
