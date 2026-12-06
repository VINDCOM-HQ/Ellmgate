import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq, and, gte, lte, sql, inArray } from "drizzle-orm"
import { db } from "#db"
import { tokenUsageDailyTable, departmentTable } from "#schema"
import { requireAnyPermission, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { evaluateLimitRow, loadEnabledTokenLimits } from "#lib/server/token-limit-evaluator.ts"
import { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
import { UsageRangeQuery } from "#lib/server/usage-range.ts"
import type { RequestHandler } from "./$types"

const querySchema = UsageRangeQuery

function limitPercentUsed(managed: TokenLimit.Managed): number {
  if (managed.limitType === "cost" && managed.maxCostMicroCents) {
    return (managed.currentCostMicroCents / managed.maxCostMicroCents) * 100
  }
  const tokenPercent = managed.maxTokens ? (managed.currentTokens / managed.maxTokens) * 100 : 0
  const costPercent =
    managed.limitType === "both" && managed.maxCostMicroCents
      ? (managed.currentCostMicroCents / managed.maxCostMicroCents) * 100
      : 0
  return Math.max(tokenPercent, costPercent)
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, ["view_all_usage", "view_department_usage", "manage_departments"])
    const allowedDepartmentIds = await resolveAllowedDepartmentIds(auth)
    const params = parseInput(querySchema, {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
    })

    const conditions = [
      eq(tokenUsageDailyTable.tenantId, auth.tenantId),
      gte(tokenUsageDailyTable.date, params.from),
      lte(tokenUsageDailyTable.date, params.to),
    ]
    if (allowedDepartmentIds) {
      conditions.push(inArray(tokenUsageDailyTable.departmentId, allowedDepartmentIds))
    }

    const [unassignedRow] = await db()
      .select({
        costMicroCents: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.costMicroCents}), 0)`.as("cost_micro_cents"),
        unpricedRequestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.unpricedRequestCount}), 0)`.as(
          "unpriced_request_count",
        ),
      })
      .from(tokenUsageDailyTable)
      .where(and(...conditions, sql`${tokenUsageDailyTable.departmentId} IS NULL`))

    const topDepartments = await db()
      .select({
        departmentId: tokenUsageDailyTable.departmentId,
        departmentName: departmentTable.name,
        unpricedRequestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.unpricedRequestCount}), 0)`.as(
          "unpriced_request_count",
        ),
        costMicroCents: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.costMicroCents}), 0)`.as("cost_micro_cents"),
      })
      .from(tokenUsageDailyTable)
      .leftJoin(departmentTable, eq(tokenUsageDailyTable.departmentId, departmentTable.id))
      .where(and(...conditions, sql`${tokenUsageDailyTable.departmentId} IS NOT NULL`))
      .groupBy(tokenUsageDailyTable.departmentId, departmentTable.name)
      .orderBy(sql`cost_micro_cents DESC`)
      .limit(5)

    const now = new Date(nowMs())
    const departmentLimits = (await loadEnabledTokenLimits(auth.tenantId)).filter(
      (limit) =>
        limit.target === "department" &&
        limit.departmentId !== null &&
        TokenLimit.isActiveAt(limit, now) &&
        (!allowedDepartmentIds || allowedDepartmentIds.includes(limit.departmentId)),
    )

    const departmentsNearLimit: Array<{
      departmentId: string
      limitName: string
      percentUsed: number
      exceeded: boolean
    }> = []

    for (const limit of departmentLimits) {
      const departmentId = limit.departmentId!
      const subject = { tenantId: auth.tenantId, userId: auth.userId, roleIds: [], departmentId }
      const { managed } = await evaluateLimitRow(limit, subject, now)
      const percentUsed = limitPercentUsed(managed)
      if (percentUsed >= 80) {
        departmentsNearLimit.push({
          departmentId,
          limitName: limit.name,
          percentUsed: Math.round(percentUsed),
          exceeded: TokenLimit.isExceeded(managed),
        })
      }
    }

    return Response.json({
      data: {
        unassignedCostMicroCents: Number(unassignedRow?.costMicroCents ?? 0),
        unassignedUnpricedRequestCount: Number(unassignedRow?.unpricedRequestCount ?? 0),
        costBasis: "known_priced_subtotal_usd",
        topDepartments: topDepartments.map((row) => ({
          departmentId: row.departmentId,
          departmentName: row.departmentName ?? "Unknown",
          costMicroCents: Number(row.costMicroCents ?? 0),
          unpricedRequestCount: Number(row.unpricedRequestCount ?? 0),
        })),
        departmentsNearLimit,
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
