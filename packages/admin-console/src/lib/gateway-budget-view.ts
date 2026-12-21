import { formatCost, formatTokens } from "#lib/utils/usage-metrics.ts"

export type BudgetMeterKind = "requests" | "tokens" | "cost"

export type BudgetMeterTone = "ok" | "near" | "over"

export type BudgetMeter = {
  kind: BudgetMeterKind
  label: string
  used: string | null
  limit: string
  percent: number | null
  fill: number
  tone: BudgetMeterTone
}

export type BudgetStatusTone = "green" | "amber" | "red" | "gray"

export type BudgetStatus = {
  label: string
  tone: BudgetStatusTone
  detail: string | null
}

export type BudgetLimits = {
  requestLimit: number | null
  tokenLimit: number | null
  estimatedCostLimitMicroCents: number | null
}

export type BudgetPeriodUsage = {
  requests: number
  tokens: number
  costMicroCents: number
}

export type BudgetView = BudgetLimits & {
  enabled: boolean
  hardLimitEnabled: boolean
  softLimitReachedAt: string | null
  usage?: BudgetPeriodUsage | null
}

export const BUDGET_NEAR_PERCENT = 80

function toneOf(percent: number | null): BudgetMeterTone {
  if (percent === null) return "ok"
  if (percent >= 100) return "over"
  return percent >= BUDGET_NEAR_PERCENT ? "near" : "ok"
}

function meter(
  kind: BudgetMeterKind,
  label: string,
  limit: number,
  used: number | null,
  format: (value: number) => string,
): BudgetMeter {
  const percent = used === null ? null : Math.floor((used / limit) * 100)
  return {
    kind,
    label,
    used: used === null ? null : format(used),
    limit: format(limit),
    percent,
    fill: percent === null ? 0 : Math.min(100, Math.max(0, percent)),
    tone: toneOf(percent),
  }
}

export function budgetMeters(budget: BudgetLimits & { usage?: BudgetPeriodUsage | null }): BudgetMeter[] {
  const usage = budget.usage ?? null
  return [
    ...(budget.requestLimit
      ? [meter("requests", "Requests", budget.requestLimit, usage?.requests ?? null, (value) => value.toLocaleString("en-US"))]
      : []),
    ...(budget.tokenLimit ? [meter("tokens", "Tokens", budget.tokenLimit, usage?.tokens ?? null, formatTokens)] : []),
    ...(budget.estimatedCostLimitMicroCents
      ? [meter("cost", "Est. cost", budget.estimatedCostLimitMicroCents, usage?.costMicroCents ?? null, formatCost)]
      : []),
  ]
}

export function budgetStatus(budget: BudgetView): BudgetStatus {
  if (!budget.enabled) return { label: "Disabled", tone: "gray", detail: null }
  const meters = budgetMeters(budget)
  const reached = meters.some((entry) => entry.tone === "over")
  if (reached && budget.hardLimitEnabled) return { label: "Limit reached", tone: "red", detail: "Requests are refused until the period resets." }
  if (budget.softLimitReachedAt) {
    return { label: "Soft limit reached", tone: "amber", detail: `Reached ${new Date(budget.softLimitReachedAt).toLocaleString()}` }
  }
  if (reached) return { label: "Over soft limit", tone: "amber", detail: "Requests continue; the period has gone over." }
  if (meters.some((entry) => entry.tone === "near")) return { label: "Near limit", tone: "amber", detail: null }
  return { label: "Active", tone: "green", detail: null }
}

export function budgetModelScope(budget: { provider: string | null; model: string | null }): string | null {
  if (!budget.provider && !budget.model) return null
  return `${budget.provider ?? "any provider"} / ${budget.model ?? "any model"}`
}

export function budgetPeriodLabel(periodType: string): string {
  return periodType === "monthly" ? "Monthly" : "Daily"
}

export type BudgetStatusFilter = "" | "attention" | "active" | "disabled"

export type BudgetRowSource = BudgetView & {
  id: string
  periodType: string
  provider: string | null
  model: string | null
  integrationAccessKeyId: string | null
}

export type BudgetRow<T extends BudgetRowSource = BudgetRowSource> = {
  policy: T
  scope: string
  modelScope: string | null
  meters: BudgetMeter[]
  status: BudgetStatus
}

export function budgetRow<T extends BudgetRowSource>(policy: T, scope: string): BudgetRow<T> {
  return {
    policy,
    scope,
    modelScope: budgetModelScope(policy),
    meters: budgetMeters(policy),
    status: budgetStatus(policy),
  }
}

export type BudgetFilters = {
  query: string
  status: BudgetStatusFilter
  integrationKeyId: string | null
}

function statusMatches(status: BudgetStatus, filter: BudgetStatusFilter): boolean {
  if (filter === "disabled") return status.tone === "gray"
  if (filter === "attention") return status.tone === "amber" || status.tone === "red"
  if (filter === "active") return status.tone !== "gray"
  return true
}

export function filterBudgetRows<T extends BudgetRowSource>(rows: readonly BudgetRow<T>[], filters: BudgetFilters): BudgetRow<T>[] {
  const query = filters.query.trim().toLowerCase()
  return rows.filter(
    (row) =>
      (!filters.integrationKeyId || row.policy.integrationAccessKeyId === filters.integrationKeyId) &&
      statusMatches(row.status, filters.status) &&
      (!query || `${row.scope} ${row.modelScope ?? ""}`.toLowerCase().includes(query)),
  )
}
