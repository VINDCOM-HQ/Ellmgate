import { and, eq, gte, inArray, lte, sql } from "drizzle-orm"
import { db } from "#db"
import { departmentTable, tokenUsageDailyTable } from "#schema"
import { resolveUsageDateRange, type UsageToolInput } from "./assistant-usage-input"
import { assistantCostResponseMeta, enrichAssistantCostFields } from "./usage-cost"

const sumFields = {
  inputTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.inputTokens}), 0)`.as("input_tokens"),
  outputTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.outputTokens}), 0)`.as("output_tokens"),
  reasoningTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.reasoningTokens}), 0)`.as("reasoning_tokens"),
  cacheWriteTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.cacheWriteTokens}), 0)`.as("cache_write_tokens"),
  unpricedRequestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.unpricedRequestCount}), 0)`.as(
    "unpriced_request_count",
  ),
  estimatedRequestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.estimatedRequestCount}), 0)`.as(
    "estimated_request_count",
  ),
  costMicroCents: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.costMicroCents}), 0)`.as("cost_micro_cents"),
  requestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.requestCount}), 0)`.as("request_count"),
}

function enrichUsageSummaryRow(row: Record<string, unknown>): Record<string, unknown> {
  return { ...enrichAssistantCostFields(row), costBasis: "known_priced_subtotal_usd" }
}

export async function queryAssistantUsageSummary(
  tenantId: string,
  allowedDepartmentIds: string[] | null,
  parsed: UsageToolInput,
): Promise<{
  groupBy: UsageToolInput["groupBy"]
  from: string
  to: string
  costUnit: "USD"
  costMicroCentsPerUsd: number
  rows: Array<Record<string, unknown>>
}> {
  const range = resolveUsageDateRange(parsed)

  if (allowedDepartmentIds && allowedDepartmentIds.length === 0) {
    return {
      groupBy: parsed.groupBy,
      from: range.from,
      to: range.to,
      ...assistantCostResponseMeta(),
      rows: [],
    }
  }

  const conditions = [
    eq(tokenUsageDailyTable.tenantId, tenantId),
    gte(tokenUsageDailyTable.date, range.from),
    lte(tokenUsageDailyTable.date, range.to),
  ]

  if (allowedDepartmentIds) {
    conditions.push(inArray(tokenUsageDailyTable.departmentId, allowedDepartmentIds))
  }

  let rows: Array<Record<string, unknown>>

  if (parsed.groupBy === "department") {
    const deptRows = await db()
      .select({
        departmentId: tokenUsageDailyTable.departmentId,
        departmentName: departmentTable.name,
        ...sumFields,
      })
      .from(tokenUsageDailyTable)
      .leftJoin(departmentTable, eq(tokenUsageDailyTable.departmentId, departmentTable.id))
      .where(and(...conditions))
      .groupBy(tokenUsageDailyTable.departmentId, departmentTable.name)
      .limit(100)

    rows = deptRows.map((row) =>
      enrichUsageSummaryRow({
        departmentId: row.departmentId,
        departmentName: row.departmentName ?? "Unassigned",
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        reasoningTokens: row.reasoningTokens,
        cacheWriteTokens: row.cacheWriteTokens,
        unpricedRequestCount: row.unpricedRequestCount,
        estimatedRequestCount: row.estimatedRequestCount,
        costMicroCents: row.costMicroCents,
        requestCount: row.requestCount,
      }),
    )
  } else {
    const groupColumns = {
      day: { date: tokenUsageDailyTable.date },
      model: { model: tokenUsageDailyTable.model, provider: tokenUsageDailyTable.provider },
      user: { userId: tokenUsageDailyTable.userId },
      agent: { agentId: tokenUsageDailyTable.agentId },
    } as const

    const groupByKey = parsed.groupBy as keyof typeof groupColumns
    const grouped = await db()
      .select({
        ...groupColumns[groupByKey],
        ...sumFields,
      })
      .from(tokenUsageDailyTable)
      .where(and(...conditions))
      .groupBy(...Object.values(groupColumns[groupByKey]))
      .limit(100)

    rows = (grouped as Array<Record<string, unknown>>).map(enrichUsageSummaryRow)
  }

  return {
    groupBy: parsed.groupBy,
    from: range.from,
    to: range.to,
    ...assistantCostResponseMeta(),
    rows,
  }
}
