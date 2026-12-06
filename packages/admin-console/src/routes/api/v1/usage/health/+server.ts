import { and, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm"
import { db } from "#db"
import { tokenUsageEventTable } from "#schema"
import { requireAnyPermission, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { buildUsageHealthSummary } from "#lib/utils/usage-health-metrics.ts"
import { queryGatewayChatHealth } from "#lib/server/metric-rollup.ts"
import { metricCollectionHealth } from "#lib/server/metric-collector.ts"
import { applicationLogHealth } from "#lib/server/application-log-sink.ts"
import { otlpExportHealth } from "#lib/server/otlp-export.ts"
import { siemExportHealth } from "#lib/server/siem-export-queue.ts"
import { UsageRangeQuery } from "#lib/server/usage-range.ts"
import type { RequestHandler } from "./$types"

const querySchema = UsageRangeQuery

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, ["view_all_usage", "view_department_usage", "manage_departments"])
    const allowedDepartmentIds = await resolveAllowedDepartmentIds(auth)
    const params = parseInput(querySchema, {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
    })

    const fromDate = new Date(`${params.from}T00:00:00.000Z`)
    const toDate = new Date(`${params.to}T00:00:00.000Z`)
    toDate.setUTCDate(toDate.getUTCDate() + 1)

    if (allowedDepartmentIds && allowedDepartmentIds.length === 0) {
      return Response.json({ data: buildUsageHealthSummary(null, { total: 0, errors: 0, cancelled: 0 }) })
    }

    const usageScope: SQL[] = allowedDepartmentIds
      ? [inArray(tokenUsageEventTable.departmentId, allowedDepartmentIds)]
      : []

    const [latencyRow] = await db()
      .select({
        avgLatencyMs: sql<
          number | null
        >`ROUND(AVG(${tokenUsageEventTable.latencyMs}) FILTER (WHERE ${tokenUsageEventTable.latencyMs} IS NOT NULL))::int`.as(
          "avg_latency_ms",
        ),
      })
      .from(tokenUsageEventTable)
      .where(
        and(
          eq(tokenUsageEventTable.tenantId, auth.tenantId),
          gte(tokenUsageEventTable.eventTime, fromDate),
          lt(tokenUsageEventTable.eventTime, toDate),
          ...usageScope,
        ),
      )

    const gatewayChat = await queryGatewayChatHealth(auth.tenantId, fromDate, toDate, allowedDepartmentIds)
    const health = metricCollectionHealth()
    return Response.json({
      data: {
        avgLatencyMs: latencyRow?.avgLatencyMs ?? null,
        gatewayChat,
        errorRatePercent: health.failedSamples > 0 ? null : gatewayChat.errorRate,
        complete: gatewayChat.complete && health.failedSamples === 0,
        source: "operational_metrics",
        ...(allowedDepartmentIds === null
          ? {
              collection: health,
              logs: applicationLogHealth(),
              export: await otlpExportHealth(),
              siem: await siemExportHealth(auth.tenantId),
            }
          : {}),
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
