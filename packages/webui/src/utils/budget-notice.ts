import { BudgetWarned } from "@vindcom/platform-core/gateway-api/schemas.gen"

export const BUDGET_WARNING_HEADER = "x-ellmgate-budget-warning"

const SOFT_LIMIT_REACHED = "soft_limit_reached"
const MAX_HEADER_LENGTH = 256

const HEADER_FIELDS: Readonly<Record<string, keyof BudgetNotice>> = {
  scope: "scope",
  period: "period",
  limit: "limit",
  period_start: "periodStart",
}

export type BudgetNotice = BudgetWarned

const OWNER: Record<BudgetNotice["scope"], string> = {
  tenant: "Your organisation's",
  integration_key: "This integration key's",
  user: "Your",
  role: "Your role's",
  department: "Your department's",
}

const LIMIT: Record<BudgetNotice["limit"], string> = {
  requests: "request",
  tokens: "token",
  cost: "cost",
}

type Fields = { readonly ok: true; readonly fields: Readonly<Record<string, string>> } | { readonly ok: false }

function headerFields(parts: readonly string[]): Fields {
  return parts.reduce<Fields>(
    (state, part) => {
      if (!state.ok) return state
      const separator = part.indexOf("=")
      if (separator < 0) return { ok: false }
      const field = HEADER_FIELDS[part.slice(0, separator).trim()]
      if (field === undefined) return state
      if (field in state.fields) return { ok: false }
      return { ok: true, fields: { ...state.fields, [field]: part.slice(separator + 1).trim() } }
    },
    { ok: true, fields: {} },
  )
}

export function budgetWarningFrom(headers: Headers): BudgetNotice | null {
  const raw = headers.get(BUDGET_WARNING_HEADER)
  if (!raw || raw.length > MAX_HEADER_LENGTH) return null
  const [lead, ...parts] = raw.split(";")
  if (lead?.trim() !== SOFT_LIMIT_REACHED) return null
  const fields = headerFields(parts)
  if (!fields.ok) return null
  const parsed = BudgetWarned.safeParse(fields.fields)
  return parsed.success ? parsed.data : null
}

export function budgetNoticeText(notice: BudgetNotice): string {
  return `${OWNER[notice.scope]} ${notice.period} ${LIMIT[notice.limit]} budget has been reached. Requests continue, but an admin has been alerted.`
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
