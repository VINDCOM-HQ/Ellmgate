import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { requireGatewayRequestLog } from "#lib/server/gateway-request-log-access.ts"
import {
  GATEWAY_REQUEST_LOG_CE_MAX_RETENTION_MS,
  GATEWAY_REQUEST_LOG_SCHEMA_VERSION,
  type GatewayRequestLogWriteHelperResultStatus,
} from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"

function metricFromOptional(value: number | undefined) {
  if (value === undefined) {
    return { presence: "unavailable" as const }
  }
  if (value === 0) {
    return { presence: "zero" as const, value: 0 }
  }
  return { presence: "present" as const, value }
}

const STORE_RETRY_AFTER_SECONDS = 5

function acceptedCount(status: GatewayRequestLogWriteHelperResultStatus): number {
  switch (status) {
    case "inserted":
    case "skipped_duplicate":
      return 1
    case "skipped_disabled_or_unavailable":
      return 0
    case "skipped_invalid":
      throw validationError("", "The request log record is not valid")
    case "failed_soft":
      throw new ApiError(503, "The request log could not be stored", "service_unavailable", {
        retryAfterSeconds: STORE_RETRY_AFTER_SECONDS,
      })
  }
}

function requestLogWriteEnabled(): boolean {
  const raw = process.env.GATEWAY_REQUEST_LOG_ENABLED
  if (raw === undefined || raw.trim() === "") return true
  const trimmed = raw.trim().toLowerCase()
  return !(trimmed === "false" || trimmed === "0" || trimmed === "off" || trimmed === "no")
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)
    const ingest = await readInternalIngest(request, GatewayRecordsApi.RequestLogEvent)
    const tenantId = await gatewayDeploymentTenantId()
    const requestLog = await requireGatewayRequestLog(tenantId)
    return await answerInternalIngest("gateway.requestLog", ingest, async (body) => {
      const recordedAt = new Date()
      const retentionExpiresAt = new Date(recordedAt.getTime() + GATEWAY_REQUEST_LOG_CE_MAX_RETENTION_MS)
      const omissionFlags: Array<
        "not_applicable" | "not_authorised" | "unavailable" | "client_attrs_untrusted" | "enterprise_only"
      > = ["unavailable", "not_authorised"]

      const result = await requestLog.writeGatewayRequestLog(
        {
          serverDerivedOnly: true,
          acceptClientTenantUserModelAttrs: false,
          gatewayRuntimeWired: false,
          schemaVersion: GATEWAY_REQUEST_LOG_SCHEMA_VERSION,
          record: {
            tenantId,
            requestId: body.requestId,
            traceId: body.traceId ?? body.requestId,
            recordedAt: recordedAt.toISOString(),
            provider: body.provider,
            model: body.model,
            sourceSurface: body.sourceSurface,
            integrationKeySafeRef: body.integrationKeySafeRef,
            requester: body.requesterSafeRef
              ? { presence: "present", safeRef: body.requesterSafeRef }
              : { presence: "omitted", omissionReason: "not_authorised" },
            outcome: body.outcome,
            errorClass: body.errorClass,
            errorCode: body.errorCode,
            latencyMs: metricFromOptional(body.latencyMs),
            inputTokens: metricFromOptional(body.inputTokens),
            outputTokens: metricFromOptional(body.outputTokens),
            totalTokens: metricFromOptional(body.totalTokens),
            estimatedCostMicroCents: { presence: "unavailable" },
            failoverUsed: body.failoverUsed,
            retentionClass: "ce_capped",
            retentionExpiresAt: retentionExpiresAt.toISOString(),
            edition: "community",
            redactionFlags: [],
            omissionFlags,
            bodyPresent: false,
            promptPresent: false,
            completionPresent: false,
            attachmentsPresent: false,
            toolArgsPresent: false,
            providerSecretsPresent: false,
            fullIntegrationKeyPresent: false,
            rawAuthPresent: false,
            rawProviderErrorPresent: false,
            clientAttrsTrusted: false,
            crossTenantAggregate: false,
            siemExportAllowed: false,
            longRetentionAllowed: false,
            requestLogRuntimeImplemented: false,
          },
        },
        { enabled: requestLogWriteEnabled() },
      )

      return { accepted: acceptedCount(result.status) }
    })
  } catch (e) {
    return handleError(e)
  }
}
