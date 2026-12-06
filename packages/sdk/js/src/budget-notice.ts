export type BudgetNoticeScope = "tenant" | "integration_key" | "user" | "role" | "department"
export type BudgetNoticePeriod = "daily" | "monthly"
export type BudgetNoticeLimit = "requests" | "tokens" | "cost"

export type BudgetNotice = {
  readonly scope: BudgetNoticeScope
  readonly period: BudgetNoticePeriod
  readonly limit: BudgetNoticeLimit
  readonly periodStart: string
}

const OWNER: Record<BudgetNoticeScope, string> = {
  tenant: "Your organisation's",
  integration_key: "This integration key's",
  user: "Your",
  role: "Your role's",
  department: "Your department's",
}

const LIMIT: Record<BudgetNoticeLimit, string> = {
  requests: "request",
  tokens: "token",
  cost: "cost",
}

export const BUDGET_NOTICE_FOLLOW_UP = "Requests continue, but an admin has been alerted."

export function budgetNoticeText(notice: BudgetNotice): string {
  return `${OWNER[notice.scope]} ${notice.period} ${LIMIT[notice.limit]} budget has been reached. ${BUDGET_NOTICE_FOLLOW_UP}`
}

function periodStartKey(periodStart: string): string {
  const millis = Date.parse(periodStart)
  return Number.isNaN(millis) ? periodStart : String(millis)
}

export function budgetNoticeKey(notice: BudgetNotice): string {
  return [notice.scope, notice.period, notice.limit, periodStartKey(notice.periodStart)].join(":")
}

export type NoticeOnce = { readonly show: boolean; readonly seen: ReadonlySet<string> }

export function noticeOnce(seen: ReadonlySet<string>, notice: BudgetNotice): NoticeOnce {
  const key = budgetNoticeKey(notice)
  if (seen.has(key)) return { show: false, seen }
  return { show: true, seen: new Set([...seen, key]) }
}
