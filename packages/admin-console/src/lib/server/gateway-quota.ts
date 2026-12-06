import { nowMs } from "@vindcom/admin-console-core/clock"
import type { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
import { buildLimitSubject, evaluateTokenLimits } from "#lib/server/token-limit-evaluator.ts"

export interface QuotaLimitDetail {
  name: string | null
  kind: TokenLimit.ExceededKind
  blockedUntil: string | null
}

export interface QuotaResult {
  allowed: boolean
  remainingTokens?: number
  limit?: QuotaLimitDetail
}

export async function evaluateQuota(
  tenantId: string,
  userId: string,
  userRoleIds: readonly string[],
  now: Date = new Date(nowMs()),
): Promise<QuotaResult> {
  const subject = await buildLimitSubject(tenantId, userId, userRoleIds, now)
  const evaluation = await evaluateTokenLimits(subject, now)

  if (evaluation.blocking) {
    return {
      allowed: false,
      remainingTokens: 0,
      limit: {
        name: evaluation.blocking.name,
        kind: evaluation.blocking.kind,
        blockedUntil: evaluation.blocking.blockedUntil,
      },
    }
  }

  return { allowed: true, remainingTokens: evaluation.remainingTokens ?? undefined }
}
