import { ApiError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import type { GatewayOpsAggregateApiResponse } from "#lib/server/gateway-ops-request-log-aggregate.ts"

export const REQUEST_LOG_UNAVAILABLE = "request_log_unavailable"
export const REQUEST_LOG_RETRY_AFTER_SECONDS = 30

type AggregateSummary = NonNullable<GatewayOpsAggregateApiResponse["summary"]>

export type GatewayOpsSummaryStatus = "ok" | "empty" | "partial"

export type GatewayOpsPublicSummary = Omit<
  AggregateSummary,
  | "tenantId"
  | "completenessFlags"
  | "ceMaxRetentionMs"
  | "latencySupportedApproximation"
  | "bodyPresent"
  | "crossTenantAggregate"
  | "replacesUsageDashboard"
  | "deepLinkUsagePath"
  | "siemExportAllowed"
  | "longRetentionAllowed"
>

export type GatewayOpsSummaryReply = {
  readonly status: GatewayOpsSummaryStatus
  readonly summary: GatewayOpsPublicSummary
  readonly completenessFlags: readonly string[]
}

function unavailable(): ApiError {
  return new ApiError(503, "The gateway request log is not available", REQUEST_LOG_UNAVAILABLE, {
    retryAfterSeconds: REQUEST_LOG_RETRY_AFTER_SECONDS,
  })
}

function scopeRefusal(reasonCode: string | undefined): ApiError {
  switch (reasonCode) {
    case "from_after_to":
      return validationError("from", "Must not be after to")
    case "invalid_date_range":
      return validationError("from", "Must be a date or an RFC 3339 timestamp")
    default:
      return new ApiError(403, "This request log scope is not allowed", "forbidden")
  }
}

function publicSummary(summary: AggregateSummary): GatewayOpsPublicSummary {
  const {
    tenantId: _tenantId,
    completenessFlags: _completenessFlags,
    ceMaxRetentionMs: _ceMaxRetentionMs,
    latencySupportedApproximation: _latencySupportedApproximation,
    bodyPresent: _bodyPresent,
    crossTenantAggregate: _crossTenantAggregate,
    replacesUsageDashboard: _replacesUsageDashboard,
    deepLinkUsagePath: _deepLinkUsagePath,
    siemExportAllowed: _siemExportAllowed,
    longRetentionAllowed: _longRetentionAllowed,
    ...rest
  } = summary
  return rest
}

function readyStatus(status: GatewayOpsAggregateApiResponse["status"]): GatewayOpsSummaryStatus | null {
  switch (status) {
    case "ok":
    case "empty":
    case "partial":
      return status
    default:
      return null
  }
}

export function gatewayOpsSummaryReply(aggregate: GatewayOpsAggregateApiResponse): GatewayOpsSummaryReply {
  if (aggregate.status === "denied_or_invalid_scope") throw scopeRefusal(aggregate.reasonCode)
  const status = readyStatus(aggregate.status)
  if (status === null || !aggregate.summary) throw unavailable()
  return {
    status,
    summary: publicSummary(aggregate.summary),
    completenessFlags: [...aggregate.summary.completenessFlags],
  }
}
