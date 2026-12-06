import { z } from "zod"
import { eq, and, gte, lte, sql, inArray, asc } from "drizzle-orm"
import { db } from "#db"
import { tokenUsageDailyTable } from "#schema"
import { requireAuth } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { resolveAgentUsageScope } from "#lib/server/agent-usage-scope.ts"
import type { RequestHandler } from "./$types"

const AGENT_USAGE_MAX_ROWS = 5000
const AGENT_USAGE_MAX_SPAN_DAYS = 366
const DAY_MS = 86_400_000

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

function spanDays(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS
}

const querySchema = z
  .strictObject({ from: isoDate, to: isoDate })
  .refine((value) => value.from <= value.to, { message: "from must not be after to", path: ["from"] })
  .refine((value) => spanDays(value.from, value.to) < AGENT_USAGE_MAX_SPAN_DAYS, {
    path: ["to"],
    message: `The date range may cover at most ${AGENT_USAGE_MAX_SPAN_DAYS} days`,
  })

const agentIdSchema = z.string().uuid()

export const GET: RequestHandler = async ({ request, url, params }) => {
  try {
    const auth = await requireAuth(request)
    const agentId = parseInput(agentIdSchema, params.id)
    const query = parseInput(querySchema, {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
    })
    const scope = await resolveAgentUsageScope(auth, agentId)

    const conditions = [
      eq(tokenUsageDailyTable.tenantId, auth.tenantId),
      eq(tokenUsageDailyTable.agentId, agentId),
      gte(tokenUsageDailyTable.date, query.from),
      lte(tokenUsageDailyTable.date, query.to),
    ]
    const scopedConditions =
      scope.kind === "departments"
        ? [...conditions, inArray(tokenUsageDailyTable.departmentId, scope.departmentIds)]
        : conditions

    const rows = await db()
      .select({
        date: tokenUsageDailyTable.date,
        model: tokenUsageDailyTable.model,
        provider: tokenUsageDailyTable.provider,
        inputTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.inputTokens}), 0)`.as("input_tokens"),
        outputTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.outputTokens}), 0)`.as("output_tokens"),
        reasoningTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.reasoningTokens}), 0)`.as("reasoning_tokens"),
        cacheReadTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.cacheReadTokens}), 0)`.as("cache_read_tokens"),
        cacheWriteTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.cacheWriteTokens}), 0)`.as(
          "cache_write_tokens",
        ),
        costMicroCents: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.costMicroCents}), 0)`.as("cost_micro_cents"),
        requestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.requestCount}), 0)`.as("request_count"),
      })
      .from(tokenUsageDailyTable)
      .where(and(...scopedConditions))
      .groupBy(tokenUsageDailyTable.date, tokenUsageDailyTable.model, tokenUsageDailyTable.provider)
      .orderBy(asc(tokenUsageDailyTable.date), asc(tokenUsageDailyTable.provider), asc(tokenUsageDailyTable.model))
      .limit(AGENT_USAGE_MAX_ROWS + 1)

    return Response.json(
      { data: { rows: rows.slice(0, AGENT_USAGE_MAX_ROWS), truncated: rows.length > AGENT_USAGE_MAX_ROWS } },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
