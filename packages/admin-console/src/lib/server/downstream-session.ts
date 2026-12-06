import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"

export const DOWNSTREAM_ID_TOKEN_TTL_SECONDS = 3600
export const DOWNSTREAM_REFRESH_TTL_CEILING_SECONDS = 60 * 60 * 24 * 30
export const DOWNSTREAM_REFRESH_GRACE_SECONDS = 300
const MIN_TTL_SECONDS = 60

export interface DownstreamSessionTimeouts {
  idleTimeoutMinutes: number
  absoluteTimeoutHours: number
}

export interface DownstreamTokenLifetimes {
  idTokenTtlSeconds: number
  refreshTtlSeconds: number
}

export function resolveDownstreamTokenLifetimes(input: {
  timeouts: DownstreamSessionTimeouts
  authTimeEpochSeconds: number
  nowEpochSeconds: number
}): DownstreamTokenLifetimes | null {
  const idleSeconds = input.timeouts.idleTimeoutMinutes > 0 ? input.timeouts.idleTimeoutMinutes * 60 : null
  const absoluteSeconds = input.timeouts.absoluteTimeoutHours > 0 ? input.timeouts.absoluteTimeoutHours * 3600 : null

  const remainingSeconds =
    absoluteSeconds === null ? null : input.authTimeEpochSeconds + absoluteSeconds - input.nowEpochSeconds
  if (remainingSeconds !== null && remainingSeconds <= 0) return null

  const idCandidates = [DOWNSTREAM_ID_TOKEN_TTL_SECONDS]
  if (idleSeconds !== null) idCandidates.push(idleSeconds)
  if (remainingSeconds !== null) idCandidates.push(remainingSeconds)
  const idTokenTtlSeconds = Math.max(Math.min(...idCandidates), MIN_TTL_SECONDS)

  const refreshBase =
    idleSeconds === null
      ? DOWNSTREAM_REFRESH_TTL_CEILING_SECONDS
      : Math.max(idleSeconds, idTokenTtlSeconds + DOWNSTREAM_REFRESH_GRACE_SECONDS)
  const refreshTtlSeconds = Math.max(
    Math.min(refreshBase, remainingSeconds ?? DOWNSTREAM_REFRESH_TTL_CEILING_SECONDS),
    MIN_TTL_SECONDS,
  )

  return { idTokenTtlSeconds, refreshTtlSeconds }
}

export async function getDownstreamSessionTimeouts(tenantId: string): Promise<DownstreamSessionTimeouts> {
  try {
    const [row] = await db()
      .select({
        idleTimeoutMinutes: tenantTable.agentIdleTimeoutMinutes,
        absoluteTimeoutHours: tenantTable.agentAbsoluteTimeoutHours,
      })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)
    return enforcedAgentTimeouts(row?.idleTimeoutMinutes, row?.absoluteTimeoutHours)
  } catch {
    return enforcedAgentTimeouts(null, null)
  }
}

function enforcedAgentTimeouts(
  idleTimeoutMinutes: number | null | undefined,
  absoluteTimeoutHours: number | null | undefined,
): DownstreamSessionTimeouts {
  return {
    idleTimeoutMinutes: SessionTimeoutPolicy.agentIdleMinutes(idleTimeoutMinutes),
    absoluteTimeoutHours: SessionTimeoutPolicy.agentAbsoluteHours(absoluteTimeoutHours),
  }
}
