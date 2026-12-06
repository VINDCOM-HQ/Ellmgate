import { and, eq, or } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable, sandboxPolicyTable, userTable } from "#schema"
import { safeTableFallback } from "./api-utils"
import type { AuthContext } from "./auth"
import type { SandboxPolicy } from "@vindcom/platform-core/security/sandbox-policy"

interface BuildEntriesInput {
  tenantId: string
  userId: string | undefined
  idpUserId: string
  matchedRoleIds: readonly string[]
  hostname?: string
}

export async function buildSandboxEntriesForAgent(input: BuildEntriesInput): Promise<SandboxPolicy.Entry[]> {
  const rows = await db()
    .select()
    .from(sandboxPolicyTable)
    .where(eq(sandboxPolicyTable.tenantId, input.tenantId))
    .catch(safeTableFallback<(typeof sandboxPolicyTable.$inferSelect)[]>([]))

  if (rows.length === 0) return []

  const verifiedHostnames = await loadVerifiedHostnames({
    tenantId: input.tenantId,
    userId: input.userId,
    claimedHostname: input.hostname,
  })

  const idpUserIdLc = input.idpUserId.trim().toLowerCase()
  const callerUserMatches = new Set<string>([idpUserIdLc])
  if (input.userId) {
    callerUserMatches.add(input.userId.trim().toLowerCase())
  }
  const matchedRoleIdSet = new Set(input.matchedRoleIds.map((r) => r.trim().toLowerCase()))

  return rows
    .filter((p) => {
      const scopeIdLc = p.scopeId.trim().toLowerCase()
      if (!scopeIdLc) return false
      switch (p.scope) {
        case "hostname":
          return verifiedHostnames.has(scopeIdLc)
        case "group":
          return matchedRoleIdSet.has(scopeIdLc)
        case "user":
          return callerUserMatches.has(scopeIdLc)
        default:
          return false
      }
    })
    .map((p) => ({
      scope: p.scope,
      scopeId: p.scopeId,
      spec: {
        mode: p.mode,
        allowNetwork: p.allowNetwork,
        allowHosts: (p.allowHosts ?? []) as string[],
        allowPaths: (p.allowPaths ?? []) as string[],
      },
    }))
}

async function loadVerifiedHostnames(input: {
  tenantId: string
  userId: string | undefined
  claimedHostname: string | undefined
}): Promise<Set<string>> {
  if (!input.userId) return new Set()
  const rows = await db()
    .select({ hostname: agentRegistrationTable.hostname })
    .from(agentRegistrationTable)
    .where(and(eq(agentRegistrationTable.tenantId, input.tenantId), eq(agentRegistrationTable.userId, input.userId)))
    .catch(safeTableFallback<{ hostname: string }[]>([]))

  const verified = new Set<string>()
  for (const r of rows) {
    const hn = r.hostname?.trim().toLowerCase()
    if (hn) verified.add(hn)
  }

  if (input.claimedHostname) {
    const claimed = input.claimedHostname.trim().toLowerCase()
    return verified.has(claimed) ? new Set([claimed]) : new Set()
  }
  return verified
}

export { resolveActorUserId } from "./actor-user"
