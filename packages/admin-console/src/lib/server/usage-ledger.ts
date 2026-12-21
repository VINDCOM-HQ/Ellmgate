import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, isNull, or, sql } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  tokenUsageEventTable,
  tokenLimitReservationTable,
  gatewayBudgetReservationTable,
  integrationAccessKeyTable,
} from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  resolveUsageValuation,
  valueUsage,
  adminOverrideRates,
  type UsageValuation,
} from "#lib/server/usage-pricing.ts"
import { resolveUsageAttribution, upsertTokenUsageDaily } from "#lib/server/usage-attribution.ts"
import type { TokenUsageSource } from "#lib/server/token-usage-source.ts"
import { assertSameUsageReplay, type RecordedUsage } from "#lib/server/usage-replay.ts"

export const USAGE_TRACE_LOCK_NAMESPACE = 173

export interface UsageLedgerEntry {
  tenantId: string
  userId: string
  agentId: string | null
  usageSource: TokenUsageSource | null
  personaName?: string | null
  sessionId: string | null
  traceId: string | null
  idempotencyKey?: string | null
  model: string
  provider: string
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costMicroCents: number
  latencyMs: number | null
  eventTime: Date
  valuation?: UsageValuation
  measurementSource?: "reported" | "estimated" | "unavailable"
  reservationId?: string | null
}

export interface UsageLedgerResult {
  recorded: boolean
  duplicate: boolean
}

export type UsageDedupeKey = { column: "idempotency_key" | "trace_id"; value: string }

export function usageDedupeKey(entry: Pick<UsageLedgerEntry, "idempotencyKey" | "traceId">): UsageDedupeKey | null {
  if (entry.idempotencyKey) return { column: "idempotency_key", value: entry.idempotencyKey }
  if (entry.traceId) return { column: "trace_id", value: entry.traceId }
  return null
}

async function recordedUsage(tenantId: string, key: UsageDedupeKey): Promise<RecordedUsage | null> {
  await db().execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${key.column}:${key.value}`}, ${USAGE_TRACE_LOCK_NAMESPACE}))`,
  )
  const column = key.column === "idempotency_key" ? tokenUsageEventTable.idempotencyKey : tokenUsageEventTable.traceId
  const [existing] = await db()
    .select({
      userId: tokenUsageEventTable.userId,
      agentId: tokenUsageEventTable.agentId,
      usageSource: tokenUsageEventTable.usageSource,
      personaName: tokenUsageEventTable.personaName,
      sessionId: tokenUsageEventTable.sessionId,
      traceId: tokenUsageEventTable.traceId,
      model: tokenUsageEventTable.model,
      provider: tokenUsageEventTable.provider,
      inputTokens: tokenUsageEventTable.inputTokens,
      outputTokens: tokenUsageEventTable.outputTokens,
      reasoningTokens: tokenUsageEventTable.reasoningTokens,
      cacheReadTokens: tokenUsageEventTable.cacheReadTokens,
      cacheWriteTokens: tokenUsageEventTable.cacheWriteTokens,
      measurementSource: tokenUsageEventTable.measurementSource,
      reservationId: tokenUsageEventTable.reservationId,
      latencyMs: tokenUsageEventTable.latencyMs,
    })
    .from(tokenUsageEventTable)
    .where(and(eq(tokenUsageEventTable.tenantId, tenantId), eq(column, key.value)))
    .limit(1)
  return existing ?? null
}

function replayOf(entry: UsageLedgerEntry): RecordedUsage {
  return {
    userId: entry.userId,
    agentId: entry.agentId,
    usageSource: entry.usageSource,
    personaName: entry.personaName ?? null,
    sessionId: entry.sessionId,
    traceId: entry.traceId,
    model: entry.model,
    provider: entry.provider,
    inputTokens: entry.inputTokens,
    outputTokens: entry.outputTokens,
    reasoningTokens: entry.reasoningTokens,
    cacheReadTokens: entry.cacheReadTokens,
    cacheWriteTokens: entry.cacheWriteTokens,
    measurementSource: entry.measurementSource ?? "unavailable",
    reservationId: entry.reservationId ?? null,
    latencyMs: entry.latencyMs,
  }
}

export async function recordUsageEntry(entry: UsageLedgerEntry): Promise<UsageLedgerResult> {
  const initialValuation =
    entry.valuation ?? (await resolveUsageValuation({ ...entry, providerId: entry.provider, modelId: entry.model }))

  return withTenantDbTransaction(entry.tenantId, async () => {
    await db().execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${entry.tenantId}, 174))`)
    const dedupeKey = usageDedupeKey(entry)
    const stored = dedupeKey ? await recordedUsage(entry.tenantId, dedupeKey) : null
    if (stored) {
      if (dedupeKey?.column === "idempotency_key") assertSameUsageReplay(stored, replayOf(entry))
      return { recorded: false, duplicate: true }
    }

    let eventTime = entry.eventTime
    let valuation = initialValuation
    let pricingAsOf = new Date(nowMs())
    if (entry.reservationId) {
      const [reservation] = await db()
        .select()
        .from(tokenLimitReservationTable)
        .where(
          and(
            eq(tokenLimitReservationTable.tenantId, entry.tenantId),
            eq(tokenLimitReservationTable.userId, entry.userId),
            eq(tokenLimitReservationTable.id, entry.reservationId),
          ),
        )
        .limit(1)
      if (reservation) {
        if (reservation.provider !== entry.provider || reservation.model !== entry.model)
          throw new ApiError(409, "Reservation does not match usage")
        eventTime = reservation.createdAt
        pricingAsOf = reservation.createdAt
        valuation = valueUsage(adminOverrideRates(reservation.pricingRates), reservation.pricingSource, entry)
      } else {
        const [integration] = await db()
          .select({
            id: gatewayBudgetReservationTable.id,
            provider: gatewayBudgetReservationTable.provider,
            model: gatewayBudgetReservationTable.model,
            pricingRates: gatewayBudgetReservationTable.pricingRates,
            pricingSource: gatewayBudgetReservationTable.pricingSource,
            createdAt: gatewayBudgetReservationTable.createdAt,
          })
          .from(gatewayBudgetReservationTable)
          .leftJoin(
            integrationAccessKeyTable,
            and(
              eq(gatewayBudgetReservationTable.integrationAccessKeyId, integrationAccessKeyTable.id),
              eq(integrationAccessKeyTable.tenantId, entry.tenantId),
            ),
          )
          .where(
            and(
              eq(gatewayBudgetReservationTable.tenantId, entry.tenantId),
              eq(gatewayBudgetReservationTable.id, entry.reservationId),
              or(
                eq(integrationAccessKeyTable.actingUserId, entry.userId),
                and(
                  isNull(gatewayBudgetReservationTable.integrationAccessKeyId),
                  eq(gatewayBudgetReservationTable.userId, entry.userId),
                ),
              ),
            ),
          )
          .limit(1)
        if (!integration) throw new ApiError(403, "Reservation not found")
        if (integration.provider !== entry.provider || integration.model !== entry.model)
          throw new ApiError(409, "Reservation does not match usage")
        eventTime = integration.createdAt
        pricingAsOf = integration.createdAt
        valuation = valueUsage(adminOverrideRates(integration.pricingRates), integration.pricingSource, entry)
      }
    }
    const attribution = await resolveUsageAttribution(entry.tenantId, entry.userId, eventTime)
    const measurementSource = entry.measurementSource ?? "unavailable"

    await db()
      .insert(tokenUsageEventTable)
      .values({
        tenantId: entry.tenantId,
        userId: entry.userId,
        agentId: entry.agentId,
        departmentId: attribution.departmentId,
        costCentre: attribution.costCentre,
        membershipId: attribution.membershipId,
        sessionId: entry.sessionId,
        usageSource: entry.usageSource,
        personaName: entry.personaName ?? null,
        traceId: entry.traceId,
        idempotencyKey: entry.idempotencyKey ?? null,
        model: entry.model,
        provider: entry.provider,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        reasoningTokens: entry.reasoningTokens,
        cacheReadTokens: entry.cacheReadTokens,
        cacheWriteTokens: entry.cacheWriteTokens,
        costMicroCents: valuation.costMicroCents,
        pricingStatus: valuation.pricingStatus,
        pricingSource: valuation.pricingSource,
        pricingAsOf,
        pricingRates: valuation.pricingRates ? { ...valuation.pricingRates } : null,
        currency: valuation.currency,
        measurementSource,
        reservationId: entry.reservationId ?? null,
        occurredAt: entry.eventTime,
        latencyMs: entry.latencyMs,
        eventTime,
      })

    await upsertTokenUsageDaily({
      tenantId: entry.tenantId,
      userId: entry.userId,
      agentId: entry.agentId,
      date: eventTime.toISOString().slice(0, 10),
      model: entry.model,
      provider: entry.provider,
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      reasoningTokens: entry.reasoningTokens,
      cacheReadTokens: entry.cacheReadTokens,
      cacheWriteTokens: entry.cacheWriteTokens,
      costMicroCents: valuation.costMicroCents,
      requestCount: 1,
      unpricedRequestCount: valuation.pricingStatus === "unpriced" ? 1 : 0,
      estimatedRequestCount: measurementSource === "reported" ? 0 : 1,
      attribution,
      at: eventTime,
    })

    if (entry.reservationId && measurementSource === "reported") {
      const settlement = {
        status: "settled" as const,
        actualInputTokens: entry.inputTokens + entry.cacheWriteTokens,
        actualOutputTokens: entry.outputTokens,
        actualCostMicroCents: valuation.pricingStatus === "unpriced" ? null : valuation.costMicroCents,
        settledAt: new Date(nowMs()),
      }
      await db()
        .update(tokenLimitReservationTable)
        .set(settlement)
        .where(
          and(
            eq(tokenLimitReservationTable.tenantId, entry.tenantId),
            eq(tokenLimitReservationTable.userId, entry.userId),
            eq(tokenLimitReservationTable.id, entry.reservationId),
          ),
        )
      await db()
        .update(gatewayBudgetReservationTable)
        .set(settlement)
        .where(
          and(
            eq(gatewayBudgetReservationTable.tenantId, entry.tenantId),
            eq(gatewayBudgetReservationTable.id, entry.reservationId),
          ),
        )
    }

    return { recorded: true, duplicate: false }
  })
}
