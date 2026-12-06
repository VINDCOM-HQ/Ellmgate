import { nowMs } from "@vindcom/admin-console-core/clock"
import { sql } from "drizzle-orm"
import { db } from "#db"
import { tokenUsageDailyTable } from "#schema"
import { resolvePrimaryDepartmentAt } from "#lib/server/department-utils.ts"

export interface UsageAttribution {
  departmentId: string | null
  costCentre: string | null
  membershipId: string | null
}

export async function resolveUsageAttribution(
  tenantId: string,
  userId: string,
  at: Date = new Date(nowMs()),
): Promise<UsageAttribution> {
  const resolved = await resolvePrimaryDepartmentAt(tenantId, userId, at)
  if (!resolved) {
    return { departmentId: null, costCentre: null, membershipId: null }
  }
  return {
    departmentId: resolved.departmentId,
    costCentre: resolved.costCentre,
    membershipId: resolved.membershipId,
  }
}

const dailyConflictTarget = [
  tokenUsageDailyTable.tenantId,
  tokenUsageDailyTable.userId,
  tokenUsageDailyTable.agentId,
  tokenUsageDailyTable.departmentId,
  tokenUsageDailyTable.date,
  tokenUsageDailyTable.model,
  tokenUsageDailyTable.provider,
] as const

export async function upsertTokenUsageDaily(input: {
  tenantId: string
  userId: string
  agentId: string | null
  date?: string
  model: string
  provider: string
  inputTokens: number
  outputTokens: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  costMicroCents: number
  requestCount?: number
  unpricedRequestCount?: number
  estimatedRequestCount?: number
  attribution?: UsageAttribution
  at?: Date
}): Promise<void> {
  const eventAt = input.at ?? new Date(nowMs())
  const date = input.date ?? eventAt.toISOString().slice(0, 10)
  const attribution = input.attribution ?? (await resolveUsageAttribution(input.tenantId, input.userId, eventAt))
  const reasoningTokens = input.reasoningTokens ?? 0
  const cacheReadTokens = input.cacheReadTokens ?? 0
  const cacheWriteTokens = input.cacheWriteTokens ?? 0
  const requestCount = input.requestCount ?? 1

  await db()
    .insert(tokenUsageDailyTable)
    .values({
      tenantId: input.tenantId,
      userId: input.userId,
      agentId: input.agentId,
      departmentId: attribution.departmentId,
      costCentre: attribution.costCentre,
      membershipId: attribution.membershipId,
      date,
      model: input.model,
      provider: input.provider,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
      costMicroCents: input.costMicroCents,
      requestCount,
      unpricedRequestCount: input.unpricedRequestCount ?? 0,
      estimatedRequestCount: input.estimatedRequestCount ?? 0,
    })
    .onConflictDoUpdate({
      target: [...dailyConflictTarget],
      set: {
        inputTokens: sql`${tokenUsageDailyTable.inputTokens} + ${input.inputTokens}`,
        outputTokens: sql`${tokenUsageDailyTable.outputTokens} + ${input.outputTokens}`,
        reasoningTokens: sql`${tokenUsageDailyTable.reasoningTokens} + ${reasoningTokens}`,
        cacheReadTokens: sql`${tokenUsageDailyTable.cacheReadTokens} + ${cacheReadTokens}`,
        cacheWriteTokens: sql`${tokenUsageDailyTable.cacheWriteTokens} + ${cacheWriteTokens}`,
        costMicroCents: sql`${tokenUsageDailyTable.costMicroCents} + ${input.costMicroCents}`,
        requestCount: sql`${tokenUsageDailyTable.requestCount} + ${requestCount}`,
        unpricedRequestCount: sql`${tokenUsageDailyTable.unpricedRequestCount} + ${input.unpricedRequestCount ?? 0}`,
        estimatedRequestCount: sql`${tokenUsageDailyTable.estimatedRequestCount} + ${input.estimatedRequestCount ?? 0}`,
      },
    })
}
