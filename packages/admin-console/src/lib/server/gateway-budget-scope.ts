import { and, eq, gte, inArray, isNull, or, sql, type SQL } from "drizzle-orm"
import { gatewayBudgetPolicyTable, gatewayBudgetReservationTable } from "#schema"

export type BudgetPolicyRow = typeof gatewayBudgetPolicyTable.$inferSelect

export type BudgetSubject = {
  readonly tenantId: string
  readonly userId: string
  readonly integrationAccessKeyId: string | null
  readonly roleIds: readonly string[]
  readonly departmentIds: readonly string[]
}

export type BudgetUsage = {
  readonly requests: number
  readonly tokens: number
  readonly costs: number
  readonly unknownTokens: number
  readonly unknownCosts: number
}

export type BudgetEstimate = {
  readonly tokens: number | null
  readonly cost: number | null
}

export type BudgetLimitKind = "requests" | "tokens" | "cost"

export type BudgetRefusalReason = "budget_exceeded" | "insufficient_token_estimate" | "insufficient_cost_estimate"

export type PolicyJudgement =
  | { readonly kind: "within" }
  | { readonly kind: "refuse"; readonly reason: BudgetRefusalReason }
  | { readonly kind: "soft_reached"; readonly limitKind: BudgetLimitKind }

const SCOPE_PRECEDENCE: Readonly<Record<string, number>> = {
  user: 0,
  integration_key: 1,
  role: 2,
  department: 3,
  tenant: 4,
}

export function budgetPeriodStart(period: "daily" | "monthly", now: Date): Date {
  return period === "daily"
    ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

export function policyScopeCondition(subject: BudgetSubject): SQL {
  const matches: SQL[] = [eq(gatewayBudgetPolicyTable.scopeType, "tenant")]
  const ownUser = and(
    eq(gatewayBudgetPolicyTable.scopeType, "user"),
    eq(gatewayBudgetPolicyTable.userId, subject.userId),
  )
  if (ownUser) matches.push(ownUser)
  if (subject.integrationAccessKeyId) {
    const ownKey = and(
      eq(gatewayBudgetPolicyTable.scopeType, "integration_key"),
      eq(gatewayBudgetPolicyTable.integrationAccessKeyId, subject.integrationAccessKeyId),
    )
    if (ownKey) matches.push(ownKey)
  }
  if (subject.roleIds.length > 0) {
    const ownRole = and(
      eq(gatewayBudgetPolicyTable.scopeType, "role"),
      inArray(gatewayBudgetPolicyTable.roleId, [...subject.roleIds]),
    )
    if (ownRole) matches.push(ownRole)
  }
  if (subject.departmentIds.length > 0) {
    const ownDepartment = and(
      eq(gatewayBudgetPolicyTable.scopeType, "department"),
      inArray(gatewayBudgetPolicyTable.departmentId, [...subject.departmentIds]),
    )
    if (ownDepartment) matches.push(ownDepartment)
  }
  return or(...matches) ?? eq(gatewayBudgetPolicyTable.scopeType, "tenant")
}

export function applicablePolicyCondition(subject: BudgetSubject, provider: string, model: string): SQL | undefined {
  return and(
    eq(gatewayBudgetPolicyTable.tenantId, subject.tenantId),
    eq(gatewayBudgetPolicyTable.enabled, true),
    or(isNull(gatewayBudgetPolicyTable.provider), eq(gatewayBudgetPolicyTable.provider, provider)),
    or(isNull(gatewayBudgetPolicyTable.model), eq(gatewayBudgetPolicyTable.model, model)),
    policyScopeCondition(subject),
  )
}

export type BudgetUsageScope = Pick<
  BudgetPolicyRow,
  "scopeType" | "integrationAccessKeyId" | "userId" | "roleId" | "departmentId" | "provider" | "model"
>

export function policyUsageConditions(policy: BudgetUsageScope, tenantId: string, start: Date): SQL[] {
  const conditions: SQL[] = [
    eq(gatewayBudgetReservationTable.tenantId, tenantId),
    gte(gatewayBudgetReservationTable.createdAt, start),
  ]
  if (policy.scopeType === "integration_key" && policy.integrationAccessKeyId) {
    conditions.push(eq(gatewayBudgetReservationTable.integrationAccessKeyId, policy.integrationAccessKeyId))
  }
  if (policy.scopeType === "user" && policy.userId) {
    conditions.push(eq(gatewayBudgetReservationTable.userId, policy.userId))
  }
  if (policy.scopeType === "role" && policy.roleId) {
    conditions.push(sql`${policy.roleId}::uuid = ANY(${gatewayBudgetReservationTable.roleIds})`)
  }
  if (policy.scopeType === "department" && policy.departmentId) {
    conditions.push(sql`${policy.departmentId}::uuid = ANY(${gatewayBudgetReservationTable.departmentIds})`)
  }
  if (policy.provider != null) conditions.push(eq(gatewayBudgetReservationTable.provider, policy.provider))
  if (policy.model != null) conditions.push(eq(gatewayBudgetReservationTable.model, policy.model))
  return conditions
}

export function hardEstimateRefusal(
  policies: readonly BudgetPolicyRow[],
  estimate: BudgetEstimate,
): BudgetRefusalReason | null {
  const hard = policies.filter((policy) => policy.hardLimitEnabled)
  if (hard.some((policy) => policy.tokenLimit != null) && estimate.tokens == null) return "insufficient_token_estimate"
  if (hard.some((policy) => policy.estimatedCostLimitMicroCents != null) && estimate.cost == null) {
    return "insufficient_cost_estimate"
  }
  return null
}

export function policiesRequireOutputBound(policies: readonly BudgetPolicyRow[]): boolean {
  return policies.some(
    (policy) => policy.hardLimitEnabled && (policy.tokenLimit != null || policy.estimatedCostLimitMicroCents != null),
  )
}

function judgeHardPolicy(policy: BudgetPolicyRow, usage: BudgetUsage, estimate: BudgetEstimate): PolicyJudgement {
  if (policy.tokenLimit != null && usage.unknownTokens > 0) {
    return { kind: "refuse", reason: "insufficient_token_estimate" }
  }
  if (policy.estimatedCostLimitMicroCents != null && usage.unknownCosts > 0) {
    return { kind: "refuse", reason: "insufficient_cost_estimate" }
  }
  const exceeded =
    (policy.requestLimit != null && usage.requests + 1 > policy.requestLimit) ||
    (policy.tokenLimit != null && estimate.tokens != null && usage.tokens + estimate.tokens > policy.tokenLimit) ||
    (policy.estimatedCostLimitMicroCents != null &&
      estimate.cost != null &&
      usage.costs + estimate.cost > policy.estimatedCostLimitMicroCents)
  return exceeded ? { kind: "refuse", reason: "budget_exceeded" } : { kind: "within" }
}

function softReachedKind(
  policy: BudgetPolicyRow,
  usage: BudgetUsage,
  estimate: BudgetEstimate,
): BudgetLimitKind | null {
  if (policy.requestLimit != null && usage.requests + 1 >= policy.requestLimit) return "requests"
  if (
    policy.tokenLimit != null &&
    estimate.tokens != null &&
    usage.unknownTokens === 0 &&
    usage.tokens + estimate.tokens >= policy.tokenLimit
  ) {
    return "tokens"
  }
  if (
    policy.estimatedCostLimitMicroCents != null &&
    estimate.cost != null &&
    usage.unknownCosts === 0 &&
    usage.costs + estimate.cost >= policy.estimatedCostLimitMicroCents
  ) {
    return "cost"
  }
  return null
}

export function judgePolicy(policy: BudgetPolicyRow, usage: BudgetUsage, estimate: BudgetEstimate): PolicyJudgement {
  if (policy.hardLimitEnabled) return judgeHardPolicy(policy, usage, estimate)
  const limitKind = softReachedKind(policy, usage, estimate)
  return limitKind ? { kind: "soft_reached", limitKind } : { kind: "within" }
}

export function byScopePrecedence(policies: readonly BudgetPolicyRow[]): BudgetPolicyRow[] {
  return [...policies].sort(
    (left, right) => (SCOPE_PRECEDENCE[left.scopeType] ?? 9) - (SCOPE_PRECEDENCE[right.scopeType] ?? 9),
  )
}
