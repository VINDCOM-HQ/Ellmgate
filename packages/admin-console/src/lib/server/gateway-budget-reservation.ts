import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, isNull, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { resolveRatesForPricing } from "#lib/server/usage-pricing.ts"
import { reserveTokenLimit, settleTokenLimit, type AdditionalCostLimit } from "#lib/server/token-limit-reservation.ts"
import { conservativeCostMicroCents } from "#lib/server/budget-cost.ts"
import { buildLimitSubject } from "#lib/server/token-limit-evaluator.ts"
import { integrationKeyBudgetRoleIds } from "#lib/server/integration-key-budget-roles.ts"
import {
  applicablePolicyCondition,
  budgetPeriodStart,
  byScopePrecedence,
  hardEstimateRefusal,
  judgePolicy,
  policiesRequireOutputBound,
  policyUsageConditions,
  type BudgetEstimate,
  type BudgetPolicyRow,
  type BudgetSubject,
  type BudgetUsage,
} from "#lib/server/gateway-budget-scope.ts"
import {
  claimSoftBudgetWarnings,
  recordSoftBudgetAudits,
  type BudgetWarning,
  type SoftBudgetReach,
} from "#lib/server/gateway-budget-warning.ts"
import {
  gatewayBudgetPolicyTable,
  gatewayBudgetReservationTable,
  integrationAccessKeyTable,
  llmConfigTable,
} from "#schema"
export { conservativeCostMicroCents } from "#lib/server/budget-cost.ts"

type Estimates = {
  idempotencyKey: string
  provider: string
  model: string
  estimatedInputTokens: number | null
  estimatedOutputTokens: number | null
}

export type BudgetReserveInput = Estimates & {
  tenantId: string
  integrationAccessKeyId: string
}

export type CallerBudgetReserveInput = Estimates & {
  tenantId: string
  userId: string
  roleIds: readonly string[]
  additionalCostLimits?: readonly AdditionalCostLimit[]
}

export type BudgetSettleInput = {
  tenantId: string
  integrationAccessKeyId: string
  reservationId: string
  actualInputTokens: number | null
  actualOutputTokens: number | null
}

export type CallerBudgetSettleInput = {
  tenantId: string
  userId: string
  reservationId: string
  actualInputTokens: number | null
  actualOutputTokens: number | null
}

export type BudgetReserveResult =
  | { readonly allowed: true; readonly noPolicy: true }
  | {
      readonly allowed: true
      readonly reservationId: string
      readonly idempotent: boolean
      readonly requiresOutputBound: boolean
      readonly budgetWarning?: BudgetWarning
    }
  | { readonly allowed: false; readonly reason: string; readonly policyId?: string }

type Tx = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

type ReserveContext = {
  subject: BudgetSubject
  estimates: Estimates
  additionalCostLimits: readonly AdditionalCostLimit[]
}

const BUDGET_LOCK_NAMESPACE = 172
const QUOTA_LOCK_NAMESPACE = 174

function pricingSnapshot(pricing: Record<string, number> | null): { input: number; output: number } | null {
  if (!pricing) return null
  const rates = [
    pricing.inputPerMillion,
    pricing.outputPerMillion,
    pricing.cacheReadPerMillion ?? 0,
    pricing.cacheWritePerMillion ?? 0,
  ]
  if (rates.some((rate) => rate == null || !Number.isFinite(rate) || rate < 0)) return null
  return { input: Math.max(rates[0]!, rates[2]!, rates[3]!), output: rates[1]! }
}

function invalidEstimate(estimates: Estimates): boolean {
  return [estimates.estimatedInputTokens, estimates.estimatedOutputTokens].some(
    (value) => value != null && (!Number.isSafeInteger(value) || value < 0),
  )
}

function estimatedTokenTotal(estimates: Estimates): number | null {
  if (estimates.estimatedInputTokens == null || estimates.estimatedOutputTokens == null) return null
  const total = estimates.estimatedInputTokens + estimates.estimatedOutputTokens
  return Number.isSafeInteger(total) ? total : null
}

async function lockBudgets(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, ${QUOTA_LOCK_NAMESPACE}))`)
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, ${BUDGET_LOCK_NAMESPACE}))`)
}

function idempotencyCondition(subject: BudgetSubject, idempotencyKey: string) {
  return subject.integrationAccessKeyId
    ? and(
        eq(gatewayBudgetReservationTable.tenantId, subject.tenantId),
        eq(gatewayBudgetReservationTable.integrationAccessKeyId, subject.integrationAccessKeyId),
        eq(gatewayBudgetReservationTable.idempotencyKey, idempotencyKey),
      )
    : and(
        eq(gatewayBudgetReservationTable.tenantId, subject.tenantId),
        isNull(gatewayBudgetReservationTable.integrationAccessKeyId),
        eq(gatewayBudgetReservationTable.userId, subject.userId),
        eq(gatewayBudgetReservationTable.idempotencyKey, idempotencyKey),
      )
}

async function readPolicyUsage(tx: Tx, policy: BudgetPolicyRow, tenantId: string, now: Date): Promise<BudgetUsage> {
  const table = gatewayBudgetReservationTable
  const [used] = await tx
    .select({
      requests: sql<number>`COUNT(*)::int`.as("requests"),
      tokens: sql<string>`COALESCE(SUM(CASE
        WHEN ${table.status} = 'settled'
          AND ${table.actualInputTokens} IS NOT NULL
          AND ${table.actualOutputTokens} IS NOT NULL
          THEN ${table.actualInputTokens} + ${table.actualOutputTokens}
        ELSE ${table.reservedInputTokens} + ${table.reservedOutputTokens}
      END), 0)::bigint`.as("tokens"),
      costs: sql<string>`COALESCE(SUM(CASE
        WHEN ${table.status} = 'settled'
          THEN COALESCE(${table.actualCostMicroCents}, ${table.reservedCostMicroCents})
        ELSE ${table.reservedCostMicroCents}
      END), 0)::bigint`.as("costs"),
      unknownTokens: sql<number>`COUNT(*) FILTER (WHERE
        (${table.status} = 'settled' AND (${table.actualInputTokens} IS NULL OR ${table.actualOutputTokens} IS NULL))
        OR (${table.status} = 'reserved' AND (${table.reservedInputTokens} IS NULL OR ${table.reservedOutputTokens} IS NULL))
      )::int`.as("unknown_tokens"),
      unknownCosts: sql<number>`COUNT(*) FILTER (WHERE
        (${table.status} = 'settled' AND ${table.actualCostMicroCents} IS NULL AND ${table.reservedCostMicroCents} IS NULL)
        OR (${table.status} = 'reserved' AND ${table.reservedCostMicroCents} IS NULL)
      )::int`.as("unknown_costs"),
    })
    .from(table)
    .where(and(...policyUsageConditions(policy, tenantId, budgetPeriodStart(policy.periodType, now))))
  return {
    requests: Number(used?.requests ?? 0),
    tokens: Number(used?.tokens ?? 0),
    costs: Number(used?.costs ?? 0),
    unknownTokens: Number(used?.unknownTokens ?? 0),
    unknownCosts: Number(used?.unknownCosts ?? 0),
  }
}

async function resolvePricing(tx: Tx, tenantId: string, provider: string, model: string) {
  const [configuredModel] = await tx
    .select({ pricing: llmConfigTable.pricing })
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, tenantId),
        eq(llmConfigTable.providerId, provider),
        eq(llmConfigTable.modelId, model),
        eq(llmConfigTable.enabled, true),
      ),
    )
    .limit(1)
  return resolveRatesForPricing({ pricing: configuredModel?.pricing, providerId: provider, modelId: model })
}

type PolicyVerdict =
  | { readonly allowed: false; readonly reason: string; readonly policyId: string }
  | { readonly allowed: true; readonly reaches: readonly SoftBudgetReach[] }

async function judgePolicies(
  tx: Tx,
  policies: readonly BudgetPolicyRow[],
  tenantId: string,
  estimate: BudgetEstimate,
  now: Date,
): Promise<PolicyVerdict> {
  const reaches: SoftBudgetReach[] = []
  for (const policy of policies) {
    const judgement = judgePolicy(policy, await readPolicyUsage(tx, policy, tenantId, now), estimate)
    if (judgement.kind === "refuse") return { allowed: false, reason: judgement.reason, policyId: policy.id }
    if (judgement.kind === "soft_reached") {
      reaches.push({ policy, limitKind: judgement.limitKind, periodStart: budgetPeriodStart(policy.periodType, now) })
    }
  }
  return { allowed: true, reaches }
}

async function reserveForSubject(
  tx: Tx,
  context: ReserveContext,
): Promise<{
  result: BudgetReserveResult
  warnings: readonly BudgetWarning[]
}> {
  const { subject, estimates } = context
  const now = new Date(nowMs())
  const [existing] = await tx
    .select()
    .from(gatewayBudgetReservationTable)
    .where(idempotencyCondition(subject, estimates.idempotencyKey))
    .limit(1)
  if (existing) {
    const sameRequest =
      existing.status === "reserved" &&
      existing.provider === estimates.provider &&
      existing.model === estimates.model &&
      existing.reservedInputTokens === estimates.estimatedInputTokens &&
      existing.reservedOutputTokens === estimates.estimatedOutputTokens
    return {
      result: sameRequest
        ? {
            allowed: true,
            reservationId: existing.id,
            idempotent: true,
            requiresOutputBound: existing.requiresOutputBound,
          }
        : { allowed: false, reason: "idempotency_key_reused" },
      warnings: [],
    }
  }

  const policies = byScopePrecedence(
    await tx
      .select()
      .from(gatewayBudgetPolicyTable)
      .where(applicablePolicyCondition(subject, estimates.provider, estimates.model)),
  )
  const { rates, source } = await resolvePricing(tx, subject.tenantId, estimates.provider, estimates.model)
  const pricing = rates ? { ...rates } : null
  const estimate: BudgetEstimate = {
    tokens: estimatedTokenTotal(estimates),
    cost: conservativeCostMicroCents(pricing, estimates.estimatedInputTokens, estimates.estimatedOutputTokens),
  }
  const estimateRefusal = hardEstimateRefusal(policies, estimate)
  if (estimateRefusal) return { result: { allowed: false, reason: estimateRefusal }, warnings: [] }

  const verdict = await judgePolicies(tx, policies, subject.tenantId, estimate, now)
  if (!verdict.allowed) return { result: verdict, warnings: [] }

  const reservationId = crypto.randomUUID()
  const ordinary = await reserveTokenLimit({
    ...estimates,
    tenantId: subject.tenantId,
    userId: subject.userId,
    roleIds: subject.roleIds,
    additionalCostLimits: context.additionalCostLimits,
    reservationId,
    reservationTime: now,
    resolvedPricing: { rates, source },
  })
  if (!ordinary.allowed) return { result: ordinary, warnings: [] }
  const ordinaryReserved = !("noPolicy" in ordinary)
  if (policies.length === 0 && !ordinaryReserved) return { result: { allowed: true, noPolicy: true }, warnings: [] }

  const requiresOutputBound = policiesRequireOutputBound(policies) || ordinaryReserved
  const snapshot = pricingSnapshot(pricing)
  const [reservation] = await tx
    .insert(gatewayBudgetReservationTable)
    .values({
      id: ordinaryReserved ? ordinary.reservationId : reservationId,
      tenantId: subject.tenantId,
      integrationAccessKeyId: subject.integrationAccessKeyId,
      userId: subject.userId,
      roleIds: [...subject.roleIds],
      departmentIds: [...subject.departmentIds],
      idempotencyKey: estimates.idempotencyKey,
      provider: estimates.provider,
      model: estimates.model,
      reservedInputTokens: estimates.estimatedInputTokens,
      reservedOutputTokens: estimates.estimatedOutputTokens,
      reservedCostMicroCents: estimate.cost,
      requiresOutputBound,
      inputUsdPerMillion: snapshot?.input.toString(),
      outputUsdPerMillion: snapshot?.output.toString(),
      pricingRates: pricing,
      pricingSource: source,
      createdAt: now,
    })
    .returning({ id: gatewayBudgetReservationTable.id })
  const warnings = await claimSoftBudgetWarnings(tx, subject.tenantId, verdict.reaches)
  const budgetWarning = warnings[0]
  return {
    result: {
      allowed: true,
      reservationId: reservation!.id,
      idempotent: false,
      requiresOutputBound,
      ...(budgetWarning ? { budgetWarning } : {}),
    },
    warnings,
  }
}

async function reserveWithAudit(
  tenantId: string,
  userId: string,
  run: (tx: Tx) => Promise<{ result: BudgetReserveResult; warnings: readonly BudgetWarning[] }>,
): Promise<BudgetReserveResult> {
  const { result, warnings } = await withTenantDbTransaction(tenantId, async (tx) => {
    await lockBudgets(tx, tenantId)
    return run(tx)
  })
  await recordSoftBudgetAudits(tenantId, userId, warnings)
  return result
}

async function subjectFor(
  tenantId: string,
  userId: string,
  roleIds: readonly string[],
  integrationAccessKeyId: string | null,
): Promise<BudgetSubject> {
  const limitSubject = await buildLimitSubject(tenantId, userId, roleIds)
  const departmentIds =
    limitSubject.departmentLineageIds ?? (limitSubject.departmentId ? [limitSubject.departmentId] : [])
  return { tenantId, userId, integrationAccessKeyId, roleIds, departmentIds }
}

export async function reserveCallerBudget(input: CallerBudgetReserveInput): Promise<BudgetReserveResult> {
  if (invalidEstimate(input)) return { allowed: false, reason: "insufficient_token_estimate" }
  const subject = await subjectFor(input.tenantId, input.userId, input.roleIds, null)
  return reserveWithAudit(input.tenantId, input.userId, (tx) =>
    reserveForSubject(tx, { subject, estimates: input, additionalCostLimits: input.additionalCostLimits ?? [] }),
  )
}

export async function reserveGatewayBudget(input: BudgetReserveInput): Promise<BudgetReserveResult> {
  if (invalidEstimate(input)) return { allowed: false, reason: "insufficient_token_estimate" }
  const [key] = await withTenantDbTransaction(input.tenantId, (tx) =>
    tx
      .select({
        userId: integrationAccessKeyTable.actingUserId,
        assignedUserId: integrationAccessKeyTable.assignedUserId,
        roleIds: integrationAccessKeyTable.roleIds,
      })
      .from(integrationAccessKeyTable)
      .where(
        and(
          eq(integrationAccessKeyTable.tenantId, input.tenantId),
          eq(integrationAccessKeyTable.id, input.integrationAccessKeyId),
        ),
      )
      .limit(1),
  )
  if (!key) return { allowed: false, reason: "invalid_integration_access_key" }
  const roleIds = await integrationKeyBudgetRoleIds(input.tenantId, key)
  const subject = await subjectFor(input.tenantId, key.userId, roleIds, input.integrationAccessKeyId)
  return reserveWithAudit(input.tenantId, key.userId, (tx) =>
    reserveForSubject(tx, { subject, estimates: input, additionalCostLimits: [] }),
  )
}

type SettleResult =
  | { readonly settled: true; readonly idempotent: boolean }
  | { readonly settled: false; readonly reason: string }

async function settleBudgetRow(
  tx: Tx,
  reservation: typeof gatewayBudgetReservationTable.$inferSelect,
  actualInputTokens: number,
  actualOutputTokens: number,
): Promise<SettleResult> {
  if (reservation.status === "settled") {
    return reservation.actualInputTokens === actualInputTokens && reservation.actualOutputTokens === actualOutputTokens
      ? { settled: true, idempotent: true }
      : { settled: false, reason: "settlement_conflict" }
  }
  const actualCost = conservativeCostMicroCents(
    reservation.inputUsdPerMillion == null || reservation.outputUsdPerMillion == null
      ? null
      : {
          inputPerMillion: Number(reservation.inputUsdPerMillion),
          outputPerMillion: Number(reservation.outputUsdPerMillion),
        },
    actualInputTokens,
    actualOutputTokens,
  )
  await tx
    .update(gatewayBudgetReservationTable)
    .set({
      status: "settled",
      actualInputTokens,
      actualOutputTokens,
      actualCostMicroCents: actualCost,
      settledAt: new Date(nowMs()),
    })
    .where(eq(gatewayBudgetReservationTable.id, reservation.id))
  return { settled: true, idempotent: false }
}

function invalidActualUsage(input: { actualInputTokens: number | null; actualOutputTokens: number | null }): boolean {
  return [input.actualInputTokens, input.actualOutputTokens].some(
    (value) => value != null && (!Number.isSafeInteger(value) || value < 0),
  )
}

export async function settleGatewayBudget(input: BudgetSettleInput): Promise<SettleResult> {
  if (invalidActualUsage(input)) return { settled: false, reason: "invalid_actual_usage" }
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    await lockBudgets(tx, input.tenantId)
    const [reservation] = await tx
      .select()
      .from(gatewayBudgetReservationTable)
      .where(
        and(
          eq(gatewayBudgetReservationTable.tenantId, input.tenantId),
          eq(gatewayBudgetReservationTable.integrationAccessKeyId, input.integrationAccessKeyId),
          eq(gatewayBudgetReservationTable.id, input.reservationId),
        ),
      )
      .limit(1)
      .for("update")
    if (!reservation) return { settled: false, reason: "reservation_not_found" }
    if (input.actualInputTokens == null || input.actualOutputTokens == null) {
      return reservation.status === "settled"
        ? { settled: false, reason: "settlement_conflict" }
        : { settled: false, reason: "actual_usage_unknown" }
    }
    const settled = await settleBudgetRow(tx, reservation, input.actualInputTokens, input.actualOutputTokens)
    if (!settled.settled || settled.idempotent) return settled
    const [key] = await tx
      .select({ userId: integrationAccessKeyTable.actingUserId })
      .from(integrationAccessKeyTable)
      .where(
        and(
          eq(integrationAccessKeyTable.tenantId, input.tenantId),
          eq(integrationAccessKeyTable.id, input.integrationAccessKeyId),
        ),
      )
      .limit(1)
    if (key) await settleTokenLimit({ ...input, userId: key.userId })
    return settled
  })
}

export async function settleCallerBudget(input: CallerBudgetSettleInput): Promise<SettleResult> {
  if (invalidActualUsage(input)) return { settled: false, reason: "invalid_actual_usage" }
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    await lockBudgets(tx, input.tenantId)
    const [reservation] = await tx
      .select()
      .from(gatewayBudgetReservationTable)
      .where(
        and(
          eq(gatewayBudgetReservationTable.tenantId, input.tenantId),
          isNull(gatewayBudgetReservationTable.integrationAccessKeyId),
          eq(gatewayBudgetReservationTable.userId, input.userId),
          eq(gatewayBudgetReservationTable.id, input.reservationId),
        ),
      )
      .limit(1)
      .for("update")
    const ordinary = await settleTokenLimit(input)
    if (!reservation) return ordinary
    if (input.actualInputTokens == null || input.actualOutputTokens == null) {
      return { settled: false, reason: "actual_usage_unknown" }
    }
    const settled = await settleBudgetRow(tx, reservation, input.actualInputTokens, input.actualOutputTokens)
    if (!settled.settled) return settled
    if (!ordinary.settled && ordinary.reason !== "reservation_not_found") return ordinary
    return settled
  })
}
