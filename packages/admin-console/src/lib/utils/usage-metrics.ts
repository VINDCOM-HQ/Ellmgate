import { z } from "zod"

export interface UsageDayRow {
  date: string
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costMicroCents: number
  requestCount: number
  unpricedRequestCount?: number
  estimatedRequestCount?: number
}

export const DASHBOARD_REFRESH_MS = 60_000
export const AGENT_ONLINE_HISTORY_MAX = 60

export function toCount(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0
}

const Count = z.unknown().optional().transform(toCount)
const Label = z
  .string()
  .optional()
  .catch(undefined)
  .transform((value) => (value && value.length > 0 ? value : undefined))
const NullableLabel = z.string().nullable().optional().catch(undefined)

const UsageCounts = z.object({
  inputTokens: Count,
  outputTokens: Count,
  reasoningTokens: Count,
  cacheReadTokens: Count,
  cacheWriteTokens: Count,
  costMicroCents: Count,
  requestCount: Count,
  unpricedRequestCount: Count,
  estimatedRequestCount: Count,
})

const UsageRowSchema = UsageCounts.extend({
  date: Label,
  model: Label,
  provider: Label,
  userId: Label,
  agentId: Label,
  departmentId: NullableLabel,
  departmentName: Label,
  departmentCode: NullableLabel,
  costCentre: NullableLabel,
  personaName: NullableLabel,
})

const UsageDayRowSchema = UsageCounts.extend({ date: z.string() })

const UsageReportSchema = z.object({
  data: z.object({
    rows: z.array(z.unknown()).optional().catch(undefined),
    total: z.record(z.string(), z.unknown()).optional().catch(undefined),
    activeModelCount: z.unknown().optional(),
  }),
})

function withoutEmpty<T extends Record<string, unknown>>(row: T): T {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as T
}

export type UsageGroupBy = "day" | "day_model" | "model" | "user" | "agent" | "department" | "persona"

export function usageTableColumnCount(groupBy: UsageGroupBy): number {
  if (groupBy === "day_model") return 10
  if (groupBy === "model") return 9
  if (groupBy === "department") return 10
  return 8
}

export function resolveUsageApiGroupBy(groupBy: UsageGroupBy): UsageGroupBy {
  return groupBy === "day" ? "day_model" : groupBy
}

export function formatUsageDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00`)
  if (Number.isNaN(parsed.getTime())) return date
  return parsed.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

export function formatCost(microCents: number): string {
  return `$${(toCount(microCents) / 100_000_000).toFixed(2)}`
}

export function totalTokensFromRow(
  row: Pick<UsageDayRow, "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens">,
): number {
  return toCount(row.inputTokens) + toCount(row.outputTokens) + toCount(row.cacheWriteTokens)
}

export function uncachedInputTokens(row: Pick<UsageDayRow, "inputTokens" | "cacheReadTokens">): number {
  return Math.max(0, toCount(row.inputTokens) - toCount(row.cacheReadTokens))
}

export function visibleOutputTokens(row: Pick<UsageDayRow, "outputTokens" | "reasoningTokens">): number {
  return Math.max(0, toCount(row.outputTokens) - toCount(row.reasoningTokens))
}

export function totalTokensFromUsageTotal(
  total: Pick<
    UsageBreakdownRow,
    "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens"
  >,
): number {
  return totalTokensFromRow(total)
}

export interface UsageBreakdownRow {
  date?: string
  model?: string
  provider?: string
  userId?: string
  agentId?: string
  departmentId?: string | null
  departmentName?: string
  departmentCode?: string | null
  costCentre?: string | null
  personaName?: string | null
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costMicroCents: number
  requestCount: number
  unpricedRequestCount?: number
  estimatedRequestCount?: number
}

export function normalizeUsageTotals(total: unknown): UsageBreakdownRow {
  const parsed = UsageCounts.safeParse(total ?? {})
  return parsed.success ? parsed.data : UsageCounts.parse({})
}

export function parseUsageRows(data: unknown): UsageBreakdownRow[] {
  if (!Array.isArray(data)) return []
  return data.flatMap((row) => {
    const parsed = UsageRowSchema.safeParse(row)
    if (!parsed.success) return []
    const { departmentId, personaName, ...rest } = parsed.data
    return [
      {
        ...withoutEmpty(rest),
        ...(departmentId !== undefined ? { departmentId } : {}),
        ...(personaName !== undefined ? { personaName } : {}),
      },
    ]
  })
}

export interface UsageApiPayload {
  rows: UsageBreakdownRow[]
  total: UsageBreakdownRow
  activeModelCount: number
}

export interface UsageReport {
  rows?: unknown
  total?: Record<string, unknown>
  activeModelCount?: unknown
}

export function usageReportOf(json: unknown): UsageReport {
  const parsed = UsageReportSchema.safeParse(json)
  if (!parsed.success) return {}
  return withoutEmpty({
    rows: parsed.data.data.rows,
    total: parsed.data.data.total,
    activeModelCount: parsed.data.data.activeModelCount,
  })
}

export function parseUsageApiPayload(json: unknown): UsageApiPayload {
  const report = usageReportOf(json)
  return {
    rows: parseUsageRows(report.rows),
    total: normalizeUsageTotals(report.total),
    activeModelCount: toCount(report.activeModelCount),
  }
}

export function parseUsageDailyRows(data: unknown): UsageDayRow[] {
  if (!Array.isArray(data)) return []
  return data.flatMap((row) => {
    const parsed = UsageDayRowSchema.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}

export function currentMonthRange(now = new Date()): { from: string; to: string } {
  const to = now.toISOString().slice(0, 10)
  const from = `${to.slice(0, 7)}-01`
  return { from, to }
}

export function appendRollingSample(samples: number[], value: number, maxLen: number): number[] {
  const next = [...samples, value]
  if (next.length <= maxLen) return next
  return next.slice(next.length - maxLen)
}
