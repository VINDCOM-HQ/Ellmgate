import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { tokenLimitReservationTable } from "#schema"
import { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
import {
  buildLimitSubject,
  effectiveUsageWindow,
  limitAppliesToSubject,
  loadEnabledTokenLimits,
  readLimitUsage,
  type LimitUsage,
  type TokenLimitRow,
} from "#lib/server/token-limit-evaluator.ts"
import { conservativeCostMicroCents } from "#lib/server/budget-cost.ts"
import { resolvePricingRates, type PricingRates, type PricingSource } from "#lib/server/usage-pricing.ts"

export const QUOTA_RESERVATION_LOCK_NAMESPACE = 174

export function validateReservationEstimate(input: number | null, output: number | null): number | null {
  if (
    input == null ||
    output == null ||
    !Number.isSafeInteger(input) ||
    !Number.isSafeInteger(output) ||
    input < 0 ||
    output < 0
  )
    return null
  const total = input + output
  return Number.isSafeInteger(total) ? total : null
}

export function reservationExceedsLimit(
  limit: { limitType: string; maxTokens: number | null; maxCostMicroCents: number | null },
  used: LimitUsage,
  tokens: number,
  cost: number | null,
): boolean {
  if (limit.limitType !== "cost" && limit.maxTokens != null && used.tokens + tokens > limit.maxTokens) return true
  return (
    limit.limitType !== "tokens" &&
    limit.maxCostMicroCents != null &&
    (cost == null || (used.unpricedRequests ?? 0) > 0 || used.costMicroCents + cost > limit.maxCostMicroCents)
  )
}

export type AdditionalCostLimit = {
  readonly id: string
  readonly name: string
  readonly maxCostMicroCents: number
}

export function additionalCostLimitRow(tenantId: string, limit: AdditionalCostLimit, now: Date): TokenLimitRow {
  return {
    id: limit.id,
    tenantId,
    name: limit.name,
    target: "global",
    roleId: null,
    departmentId: null,
    period: "monthly",
    limitType: "cost",
    maxTokens: null,
    maxCostMicroCents: limit.maxCostMicroCents,
    startsAt: new Date(0),
    endsAt: null,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
}

export type QuotaReserveInput = {
  tenantId: string
  userId: string
  roleIds: readonly string[]
  additionalCostLimits?: readonly AdditionalCostLimit[]
  idempotencyKey: string
  reservationId?: string
  resolvedPricing?: { rates: PricingRates | null; source: PricingSource }
  reservationTime?: Date
  provider: string
  model: string
  estimatedInputTokens: number | null
  estimatedOutputTokens: number | null
}

export async function reserveTokenLimit(input: QuotaReserveInput) {
  const now = input.reservationTime ?? new Date(nowMs())
  const pricing =
    input.resolvedPricing ??
    (await resolvePricingRates({ tenantId: input.tenantId, providerId: input.provider, modelId: input.model }))
  const rates = pricing.rates ? { ...pricing.rates } : null
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId}, ${QUOTA_RESERVATION_LOCK_NAMESPACE}))`,
    )
    const subject = await buildLimitSubject(input.tenantId, input.userId, input.roleIds, now)
    const configuredLimits = (await loadEnabledTokenLimits(input.tenantId)).filter((limit) =>
      limitAppliesToSubject(limit, subject, now),
    )
    const limits = [
      ...configuredLimits,
      ...(input.additionalCostLimits ?? []).map((limit) => additionalCostLimitRow(input.tenantId, limit, now)),
    ]
    if (limits.length === 0) return { allowed: true as const, noPolicy: true as const }
    const total = validateReservationEstimate(input.estimatedInputTokens, input.estimatedOutputTokens)
    if (total == null) return { allowed: false as const, reason: "insufficient_token_estimate" }
    const cost = conservativeCostMicroCents(rates, input.estimatedInputTokens, input.estimatedOutputTokens)
    const [existing] = await tx
      .select()
      .from(tokenLimitReservationTable)
      .where(
        and(
          eq(tokenLimitReservationTable.tenantId, input.tenantId),
          eq(tokenLimitReservationTable.userId, input.userId),
          eq(tokenLimitReservationTable.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1)
    if (existing) {
      const same =
        existing.status === "reserved" &&
        existing.provider === input.provider &&
        existing.model === input.model &&
        existing.reservedInputTokens === input.estimatedInputTokens &&
        existing.reservedOutputTokens === input.estimatedOutputTokens
      return same
        ? { allowed: true as const, reservationId: existing.id, requiresOutputBound: true, idempotent: true }
        : { allowed: false as const, reason: "idempotency_key_reused" }
    }
    for (const limit of limits) {
      const window = effectiveUsageWindow(limit, TokenLimit.periodBounds(TokenLimit.Period.parse(limit.period), now))
      const used = await readLimitUsage(limit, subject, window)
      if (reservationExceedsLimit(limit, used, total, cost)) {
        return {
          allowed: false as const,
          reason: cost == null && limit.limitType !== "tokens" ? "insufficient_cost_estimate" : "budget_exceeded",
          policyId: limit.id,
        }
      }
    }
    const [row] = await tx
      .insert(tokenLimitReservationTable)
      .values({
        id: input.reservationId,
        tenantId: input.tenantId,
        userId: input.userId,
        departmentId: subject.departmentId,
        idempotencyKey: input.idempotencyKey,
        provider: input.provider,
        model: input.model,
        reservedInputTokens: input.estimatedInputTokens!,
        reservedOutputTokens: input.estimatedOutputTokens!,
        reservedCostMicroCents: cost,
        pricingRates: rates,
        pricingSource: pricing.source,
        createdAt: now,
      })
      .returning({ id: tokenLimitReservationTable.id })
    return { allowed: true as const, reservationId: row!.id, requiresOutputBound: true, idempotent: false }
  })
}

export async function settleTokenLimit(input: {
  tenantId: string
  userId: string
  reservationId: string
  actualInputTokens: number | null
  actualOutputTokens: number | null
}) {
  if (validateReservationEstimate(input.actualInputTokens, input.actualOutputTokens) == null) {
    return { settled: false as const, reason: "actual_usage_unknown" }
  }
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId}, ${QUOTA_RESERVATION_LOCK_NAMESPACE}))`,
    )
    const condition = and(
      eq(tokenLimitReservationTable.tenantId, input.tenantId),
      eq(tokenLimitReservationTable.userId, input.userId),
      eq(tokenLimitReservationTable.id, input.reservationId),
    )
    const [row] = await tx.select().from(tokenLimitReservationTable).where(condition).limit(1).for("update")
    if (!row) return { settled: false as const, reason: "reservation_not_found" }
    if (row.status === "settled") {
      return row.actualInputTokens === input.actualInputTokens && row.actualOutputTokens === input.actualOutputTokens
        ? { settled: true as const, idempotent: true }
        : { settled: false as const, reason: "settlement_conflict" }
    }
    await tx
      .update(tokenLimitReservationTable)
      .set({
        status: "settled",
        actualInputTokens: input.actualInputTokens,
        actualOutputTokens: input.actualOutputTokens,
        actualCostMicroCents: conservativeCostMicroCents(
          row.pricingRates,
          input.actualInputTokens,
          input.actualOutputTokens,
        ),
        settledAt: new Date(nowMs()),
      })
      .where(condition)
    return { settled: true as const, idempotent: false }
  })
}
