import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { inArray } from "drizzle-orm"
import { db } from "#db"
import { securityConfigTable, traceSpanTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError, safeTableFallback } from "#lib/server/api-utils.ts"
import { redactLogMessage } from "#lib/server/observability-redaction.ts"
import { clampObservabilityTimestamp } from "#lib/server/application-log-ingest.ts"
import { consumeGatewayLogAllowance } from "#lib/server/operational-log-limits.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { filterStorableSpans } from "#lib/server/otel-ingest.ts"
import { getEffectiveLicenseContext, getFeatureAccess } from "#lib/server/license-features.ts"
import { enqueueOtlpSpans } from "#lib/server/otlp-export.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    await consumeGatewayLogAllowance()
    const ingest = await readInternalIngest(
      request,
      GatewayRecordsApi.TraceSpanBatch,
      GatewayRecordsApi.TRACE_SPAN_BATCH_MAX_BYTES,
    )
    const tenantId = await gatewayDeploymentTenantId()
    return await answerInternalIngest("gateway.traceSpans", ingest, async (body) => {
      const rows = body.spans.map((span) => ({
        tenantId,
        traceId: span.traceId,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId ?? undefined,
        name: redactLogMessage(span.name),
        kind: span.kind ?? undefined,
        serviceName: span.serviceName ?? undefined,
        sessionId: span.sessionId ?? undefined,
        userId: span.userId ?? undefined,
        startTime: new Date(clampObservabilityTimestamp(span.startedAt)),
        endTime: span.endedAt ? new Date(clampObservabilityTimestamp(span.endedAt)) : undefined,
        durationMs: span.durationMs ?? undefined,
        status: span.status,
        attributes: span.attributes,
      }))

      const tenantIds = [...new Set(rows.map((row) => row.tenantId))]
      const securityRows = await db()
        .select({
          tenantId: securityConfigTable.tenantId,
          storeTraceSpans: securityConfigTable.storeTraceSpans,
          allowOpenTelemetryExport: securityConfigTable.allowOpenTelemetryExport,
        })
        .from(securityConfigTable)
        .where(inArray(securityConfigTable.tenantId, tenantIds))
        .catch(safeTableFallback([]))

      const optedOutTenantIds = new Set(
        securityRows.filter((row) => row.storeTraceSpans === false).map((row) => row.tenantId),
      )
      const entitledRows = filterStorableSpans(rows, optedOutTenantIds)

      if (entitledRows.length > 0) {
        await db().insert(traceSpanTable).values(entitledRows).onConflictDoNothing()
      }

      for (const config of securityRows) {
        if (config.allowOpenTelemetryExport !== true) continue
        const license = await getEffectiveLicenseContext(config.tenantId)
        if (getFeatureAccess(license, "siemExport") === "available") {
          await enqueueOtlpSpans(rows.filter((row) => row.tenantId === config.tenantId))
        }
      }

      return { accepted: entitledRows.length }
    })
  } catch (e) {
    return handleError(e)
  }
}
