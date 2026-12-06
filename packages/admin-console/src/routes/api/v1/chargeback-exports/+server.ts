import { eq, and, gte, lte, sql, inArray } from "drizzle-orm"
import { db } from "#db"
import { tokenUsageDailyTable, departmentTable, tokenLimitTable } from "#schema"
import { requireAnyPermission, resolveChargebackDepartmentIds } from "#lib/server/department-auth.ts"
import { csvCell, csvNumberCell } from "#lib/server/csv-cell.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { UsageRangeQuery } from "#lib/server/usage-range.ts"
import type { RequestHandler } from "./$types"

const querySchema = UsageRangeQuery

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, ["export_chargeback", "manage_departments"])
    const allowedDepartmentIds = await resolveChargebackDepartmentIds(auth)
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

    const rows = await db()
      .select({
        departmentId: tokenUsageDailyTable.departmentId,
        costCentre: tokenUsageDailyTable.costCentre,
        departmentName: departmentTable.name,
        departmentCode: departmentTable.code,
        glAccount: departmentTable.glAccount,
        inputTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.inputTokens}), 0)`.as("input_tokens"),
        outputTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.outputTokens}), 0)`.as("output_tokens"),
        costMicroCents: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.costMicroCents}), 0)`.as("cost_micro_cents"),
        requestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.requestCount}), 0)`.as("request_count"),
        cacheWriteTokens: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.cacheWriteTokens}), 0)`.as(
          "cache_write_tokens",
        ),
        unpricedRequestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.unpricedRequestCount}), 0)`.as(
          "unpriced_request_count",
        ),
        estimatedRequestCount: sql<number>`COALESCE(SUM(${tokenUsageDailyTable.estimatedRequestCount}), 0)`.as(
          "estimated_request_count",
        ),
      })
      .from(tokenUsageDailyTable)
      .leftJoin(departmentTable, eq(tokenUsageDailyTable.departmentId, departmentTable.id))
      .where(and(...conditions))
      .groupBy(
        tokenUsageDailyTable.departmentId,
        tokenUsageDailyTable.costCentre,
        departmentTable.name,
        departmentTable.code,
        departmentTable.glAccount,
      )

    const header = [
      "department_id",
      "department_code",
      "department_name",
      "cost_centre",
      "gl_account",
      "input_tokens",
      "output_tokens",
      "cost_usd",
      "request_count",
      "period_start",
      "period_end",
      "cache_write_tokens",
      "unpriced_request_count",
      "estimated_request_count",
      "cost_basis",
    ].join(",")

    const lines = rows.map((row) =>
      [
        csvCell(row.departmentId ?? ""),
        csvCell(row.departmentCode ?? ""),
        csvCell(row.departmentName ?? "Unassigned"),
        csvCell(row.costCentre ?? ""),
        csvCell(row.glAccount ?? ""),
        csvNumberCell(row.inputTokens ?? 0),
        csvNumberCell(row.outputTokens ?? 0),
        (Number(row.costMicroCents ?? 0) / 100_000_000).toFixed(6),
        csvNumberCell(row.requestCount ?? 0),
        params.from,
        params.to,
        csvNumberCell(row.cacheWriteTokens ?? 0),
        csvNumberCell(row.unpricedRequestCount ?? 0),
        csvNumberCell(row.estimatedRequestCount ?? 0),
        "known_priced_subtotal_usd",
      ].join(","),
    )

    await auditLog(auth, request, 200, {
      forceLog: true,
      details: { resource: "usage", action: "export.chargeback", from: params.from, to: params.to },
    })

    const csv = [header, ...lines].join("\n")
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="chargeback-${params.from}-${params.to}.csv"`,
        "Cache-Control": "no-store",
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
