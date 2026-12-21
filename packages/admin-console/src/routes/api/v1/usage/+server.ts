import { z } from "zod"
import { eq, and, gte, lte, sql, inArray, type SQL } from "drizzle-orm"
import { db } from "#db"
import { tokenUsageDailyTable, departmentTable } from "#schema"
import { requireAnyPermission, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { handleError, apiErrorResponse, parseInput } from "#lib/server/api-utils.ts"
import { IsoDate, checkUsageRange } from "#lib/server/usage-range.ts"
import { PersonaUsage } from "#lib/server/persona-usage.ts"
import type { RequestHandler } from "./$types"

const USAGE_REPORT_MAX_ROWS = 5000
const querySchema = z
  .object({
    from: IsoDate,
    to: IsoDate,
    groupBy: z.enum(["day", "day_model", "model", "user", "agent", "department", "persona"]).default("day"),
    departmentId: z.string().uuid().optional(),
  })
  .superRefine(checkUsageRange)

const t = tokenUsageDailyTable
const costSum = sql`COALESCE(SUM(${t.costMicroCents}), 0)`

const sumFields = {
  inputTokens: sql<number>`COALESCE(SUM(${t.inputTokens}), 0)`.as("input_tokens"),
  outputTokens: sql<number>`COALESCE(SUM(${t.outputTokens}), 0)`.as("output_tokens"),
  reasoningTokens: sql<number>`COALESCE(SUM(${t.reasoningTokens}), 0)`.as("reasoning_tokens"),
  cacheReadTokens: sql<number>`COALESCE(SUM(${t.cacheReadTokens}), 0)`.as("cache_read_tokens"),
  cacheWriteTokens: sql<number>`COALESCE(SUM(${t.cacheWriteTokens}), 0)`.as("cache_write_tokens"),
  costMicroCents: sql<number>`COALESCE(SUM(${t.costMicroCents}), 0)`.as("cost_micro_cents"),
  requestCount: sql<number>`COALESCE(SUM(${t.requestCount}), 0)`.as("request_count"),
  unpricedRequestCount: sql<number>`COALESCE(SUM(${t.unpricedRequestCount}), 0)`.as("unpriced_request_count"),
  estimatedRequestCount: sql<number>`COALESCE(SUM(${t.estimatedRequestCount}), 0)`.as("estimated_request_count"),
}

const TOTAL_KEYS = [
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "costMicroCents",
  "requestCount",
  "unpricedRequestCount",
  "estimatedRequestCount",
] as const

type UsageTotals = Record<(typeof TOTAL_KEYS)[number], number>
type UsageQuery = z.infer<typeof querySchema>
type UsageRow = Record<string, unknown>

const groupColumns = {
  day: { date: t.date },
  day_model: { date: t.date, model: t.model, provider: t.provider },
  model: { model: t.model, provider: t.provider },
  user: { userId: t.userId },
  agent: { agentId: t.agentId },
} as const

const groupOrder: Record<keyof typeof groupColumns, SQL[]> = {
  day: [sql`${t.date} ASC`],
  day_model: [sql`${t.date} ASC`, sql`${t.model} ASC`, sql`${t.provider} ASC`],
  model: [sql`${costSum} DESC`, sql`${t.model} ASC`, sql`${t.provider} ASC`],
  user: [sql`${costSum} DESC`, sql`${t.userId} ASC NULLS LAST`],
  agent: [sql`${costSum} DESC`, sql`${t.agentId} ASC NULLS LAST`],
}

function totalsOf(row: Record<string, unknown> | undefined): UsageTotals {
  return Object.fromEntries(TOTAL_KEYS.map((key) => [key, Number(row?.[key]) || 0])) as UsageTotals
}

async function departmentRows(conditions: SQL[]): Promise<UsageRow[]> {
  const rows = await db()
    .select({
      departmentId: t.departmentId,
      costCentre: t.costCentre,
      departmentName: departmentTable.name,
      departmentCode: departmentTable.code,
      ...sumFields,
    })
    .from(t)
    .leftJoin(departmentTable, eq(t.departmentId, departmentTable.id))
    .where(and(...conditions))
    .groupBy(t.departmentId, t.costCentre, departmentTable.name, departmentTable.code)
    .orderBy(sql`${costSum} DESC`, sql`${t.departmentId} ASC NULLS LAST`, sql`${t.costCentre} ASC NULLS LAST`)
    .limit(USAGE_REPORT_MAX_ROWS + 1)
  return rows.map(({ departmentName, departmentCode, costCentre, ...row }) => ({
    ...row,
    departmentName: departmentName ?? "Unassigned",
    departmentCode: departmentCode ?? null,
    costCentre: costCentre ?? null,
  }))
}

async function groupedRows(groupBy: keyof typeof groupColumns, conditions: SQL[]): Promise<UsageRow[]> {
  const columns = groupColumns[groupBy]
  const rows = await db()
    .select({ ...columns, ...sumFields })
    .from(t)
    .where(and(...conditions))
    .groupBy(...Object.values(columns))
    .orderBy(...groupOrder[groupBy])
    .limit(USAGE_REPORT_MAX_ROWS + 1)
  return rows as UsageRow[]
}

type Report = { readonly rows: UsageRow[]; readonly total?: UsageTotals; readonly truncated?: boolean }

async function personaReport(params: UsageQuery, scope: PersonaUsage.Scope): Promise<Report> {
  const report = await PersonaUsage.report(scope, { from: params.from, to: params.to, groupBy: "persona" })
  const unattributed = report.unattributed.requestCount > 0 ? [{ personaName: null, ...report.unattributed }] : []
  return { rows: [...report.rows, ...unattributed], total: totalsOf(report.period), truncated: report.truncated }
}

async function reportRows(params: UsageQuery, conditions: SQL[], scope: PersonaUsage.Scope): Promise<Report> {
  if (params.groupBy === "persona") return personaReport(params, scope)
  const rows = await (params.groupBy === "department" ? departmentRows(conditions) : groupedRows(params.groupBy, conditions))
  return { rows }
}

async function reportTotals(conditions: SQL[]): Promise<{ total: UsageTotals; activeModelCount: number }> {
  const [row] = await db()
    .select({
      ...sumFields,
      activeModelCount: sql<number>`COUNT(DISTINCT ${t.model})`.as("active_model_count"),
    })
    .from(t)
    .where(and(...conditions))
  return { total: totalsOf(row), activeModelCount: Number(row?.activeModelCount) || 0 }
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, ["view_all_usage", "view_department_usage", "manage_departments"])
    const allowedDepartmentIds = await resolveAllowedDepartmentIds(auth)
    const params = parseInput(querySchema, {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
      groupBy: url.searchParams.get("groupBy") ?? "day",
      departmentId: url.searchParams.get("departmentId") ?? undefined,
    })

    if (params.departmentId && allowedDepartmentIds && !allowedDepartmentIds.includes(params.departmentId)) {
      return apiErrorResponse({ status: 404, message: "Department not found" })
    }

    const scope = params.departmentId
      ? [eq(t.departmentId, params.departmentId)]
      : allowedDepartmentIds
        ? [inArray(t.departmentId, allowedDepartmentIds)]
        : []
    const conditions = [eq(t.tenantId, auth.tenantId), gte(t.date, params.from), lte(t.date, params.to), ...scope]

    const totals = await reportTotals(conditions)
    const departmentIds = params.departmentId ? [params.departmentId] : allowedDepartmentIds
    const report = await reportRows(params, conditions, { tenantId: auth.tenantId, departmentIds })
    const { rows } = report
    const total = report.total ?? totals.total
    const { activeModelCount } = totals

    return Response.json(
      {
        data: {
          rows: rows.slice(0, USAGE_REPORT_MAX_ROWS),
          truncated: report.truncated === true || rows.length > USAGE_REPORT_MAX_ROWS,
          total,
          currency: "USD",
          costBasis: "known_priced_subtotal",
          activeModelCount,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
