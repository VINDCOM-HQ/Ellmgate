import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { loadGatewayRequestLog } from "#lib/server/enterprise-loader.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  GatewayRequestLogErrorClassSchema,
  GatewayRequestLogOutcomeSchema,
  GatewayRequestLogSourceSurfaceSchema,
  type GatewayRequestLogReadHelperResult,
  type GatewayRequestLogReadOptions,
} from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
import {
  GATEWAY_OPS_FORBIDDEN_QUERY_KEYS,
  isUnsafeGatewayOpsFingerprintFilterValue,
} from "#lib/utils/gateway-ops-filters.ts"
import {
  GATEWAY_OPS_CURRENT_LOGGED_SURFACES,
  GATEWAY_OPS_INCOMPLETENESS_METADATA,
} from "#lib/utils/gateway-ops-incompleteness.ts"
import { issuesValidationError, validationError } from "@vindcom/platform-core/http/api-error"

export { GATEWAY_OPS_CURRENT_LOGGED_SURFACES, GATEWAY_OPS_INCOMPLETENESS_METADATA }

export const GATEWAY_OPS_REQUEST_LOG_AGGREGATE_ROUTE = "/api/v1/gateway-ops/request-log-summary" as const

export const GATEWAY_OPS_INTERNAL_WRITE_ROUTE = "/internal/v1/gateway/request-logs" as const

export const GATEWAY_OPS_USAGE_PERMISSIONS = ["view_all_usage", "manage_departments"] as const

export const GATEWAY_OPS_REQUEST_LOG_COMPLETENESS_FLAGS = [
  "nine_request_log_surfaces_logged",
  "gateway_chat_nonstream_logged",
  "gateway_chat_stream_logged",
  "gateway_responses_nonstream_logged",
  "gateway_responses_stream_logged",
  "gateway_embeddings_nonstream_logged",
  "gateway_native_turns_logged",
  "gateway_session_summarize_refusals_logged",
  "model_refusals_excluded_from_model_grouping",
  "broad_middleware_not_logged",
  "provider_wide_logging_not_logged",
  "metrics_runtime_not_implemented",
  "siem_export_not_implemented",
  "enterprise_observability_not_implemented",
] as const

export const GATEWAY_OPS_ONE_SURFACE_COMPLETENESS_FLAGS = GATEWAY_OPS_REQUEST_LOG_COMPLETENESS_FLAGS

const optionalDateOrDateTime = z
  .string()
  .min(1)
  .refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isNaN(Date.parse(value)), "invalid_date")
  .optional()

const querySchema = z
  .object({
    from: optionalDateOrDateTime,
    to: optionalDateOrDateTime,
    provider: z.string().min(1).max(128).optional(),
    model: z.string().min(1).max(255).optional(),
    outcome: GatewayRequestLogOutcomeSchema.optional(),
    errorClass: GatewayRequestLogErrorClassSchema.optional(),
    sourceSurface: GatewayRequestLogSourceSurfaceSchema.optional(),
    integrationKeyFingerprint: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => !isUnsafeGatewayOpsFingerprintFilterValue(value), "unsafe_fingerprint")
      .optional(),
    breakdownLimit: z.coerce.number().int().positive().max(50).optional(),
    includeRedactedCounts: z
      .enum(["true", "false", "1", "0"])
      .optional()
      .transform((value) => {
        if (value === undefined) return undefined
        return value === "true" || value === "1"
      }),
  })
  .strict()

export type GatewayOpsAggregateApiStatus =
  | "ok"
  | "empty"
  | "partial"
  | "denied_or_invalid_scope"
  | "unavailable"
  | "failed_soft"

export type GatewayOpsAggregateApiResponse = {
  status: GatewayOpsAggregateApiStatus
  reasonCode?: string
  summary?: GatewayRequestLogReadHelperResult["summary"] & {
    completenessFlags: string[]
  }
  deepLinkUsagePath: "/usage"
  replacesUsageDashboard: false
  bodyPresent: false
  crossTenantAggregate: false
  siemExportAllowed: false
  longRetentionAllowed: false
  aggregateApiImplemented: true
  dashboardUiImplemented: false
  internalWriteRouteUsed: false
  internalWriteRoutePath: typeof GATEWAY_OPS_INTERNAL_WRITE_ROUTE
  browserClientAttrsTrusted: false
  incompleteness: typeof GATEWAY_OPS_INCOMPLETENESS_METADATA
  readHelperImplemented: true
  failSoft: true
}

export type GatewayOpsAggregateAuthContext = {
  tenantId: string
}

export type GatewayOpsAggregateDeps = {
  readAggregate?: (input: unknown, options?: GatewayRequestLogReadOptions) => Promise<GatewayRequestLogReadHelperResult>
  readDeps?: GatewayRequestLogReadOptions
}

function logReadError(message: string, meta: Record<string, unknown>): void {
  logger.error(message, meta)
}

async function defaultReadAggregate(
  input: unknown,
  options?: GatewayRequestLogReadOptions,
): Promise<GatewayRequestLogReadHelperResult> {
  const requestLog = await loadGatewayRequestLog()
  return requestLog.readGatewayRequestLogAggregate(input, { logError: logReadError, ...options })
}

function toIsoDateTime(value: string | undefined, endOfDay: boolean): string | undefined {
  if (!value) return undefined
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return endOfDay ? `${value}T23:59:59.999Z` : `${value}T00:00:00.000Z`
  }
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) {
    throw validationError(endOfDay ? "to" : "from", "Must be a date or an RFC 3339 timestamp")
  }
  return new Date(parsed).toISOString()
}

function assertNoForbiddenQueryKeys(params: URLSearchParams): void {
  for (const key of GATEWAY_OPS_FORBIDDEN_QUERY_KEYS) {
    if (params.has(key)) {
      throw validationError(key, "This query parameter is not accepted")
    }
  }
}

function mapHelperStatus(status: GatewayRequestLogReadHelperResult["status"]): GatewayOpsAggregateApiStatus {
  if (status === "skipped_disabled_or_unavailable") return "unavailable"
  return status
}

function enrichSummary(
  summary: NonNullable<GatewayRequestLogReadHelperResult["summary"]>,
): NonNullable<GatewayOpsAggregateApiResponse["summary"]> {
  const completenessFlags = [
    ...summary.completenessFlags,
    ...GATEWAY_OPS_REQUEST_LOG_COMPLETENESS_FLAGS.filter((flag) => !summary.completenessFlags.includes(flag)),
  ]
  return {
    ...summary,
    completenessFlags,
    deepLinkUsagePath: "/usage",
    replacesUsageDashboard: false,
    bodyPresent: false,
    crossTenantAggregate: false,
    siemExportAllowed: false,
    longRetentionAllowed: false,
  }
}

export function parseGatewayOpsAggregateQuery(url: URL): z.infer<typeof querySchema> {
  assertNoForbiddenQueryKeys(url.searchParams)
  const raw = {
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    provider: url.searchParams.get("provider") ?? undefined,
    model: url.searchParams.get("model") ?? undefined,
    outcome: url.searchParams.get("outcome") ?? undefined,
    errorClass: url.searchParams.get("errorClass") ?? undefined,
    sourceSurface: url.searchParams.get("sourceSurface") ?? undefined,
    integrationKeyFingerprint: url.searchParams.get("integrationKeyFingerprint") ?? undefined,
    breakdownLimit: url.searchParams.get("breakdownLimit") ?? undefined,
    includeRedactedCounts: url.searchParams.get("includeRedactedCounts") ?? undefined,
  }
  const parsed = querySchema.safeParse(raw)
  if (!parsed.success) {
    throw issuesValidationError(parsed.error)
  }
  return parsed.data
}

export async function loadGatewayOpsRequestLogAggregate(
  auth: GatewayOpsAggregateAuthContext,
  url: URL,
  deps: GatewayOpsAggregateDeps = {},
): Promise<GatewayOpsAggregateApiResponse> {
  if (!auth.tenantId || typeof auth.tenantId !== "string") {
    throw new ApiError(403, "Invalid tenant scope")
  }

  const query = parseGatewayOpsAggregateQuery(url)
  const from = toIsoDateTime(query.from, false)
  const to = toIsoDateTime(query.to, true)

  const readInput = {
    serverDerivedOnly: true as const,
    acceptClientTenantUserModelAttrs: false as const,
    acceptClientDateRangeAttrs: false as const,
    acceptClientEditionAttrs: false as const,
    gatewayRuntimeWired: false as const,
    uiOrApiExposed: false as const,
    allowCrossTenant: false as const,
    allowBodyReconstruction: false as const,
    allowSiemExport: false as const,
    allowLongRetention: false as const,
    tenantId: auth.tenantId,
    from,
    to,
    provider: query.provider,
    model: query.model,
    outcome: query.outcome,
    errorClass: query.errorClass,
    sourceSurface: query.sourceSurface,
    integrationKeyFingerprint: query.integrationKeyFingerprint,
    breakdownLimit: query.breakdownLimit,
    includeRedactedCounts: query.includeRedactedCounts,
  }

  const readAggregate = deps.readAggregate ?? defaultReadAggregate
  const helperResult = await readAggregate(readInput, deps.readDeps)

  return {
    status: mapHelperStatus(helperResult.status),
    reasonCode: helperResult.reasonCode,
    summary: helperResult.summary ? enrichSummary(helperResult.summary) : undefined,
    deepLinkUsagePath: "/usage",
    replacesUsageDashboard: false,
    bodyPresent: false,
    crossTenantAggregate: false,
    siemExportAllowed: false,
    longRetentionAllowed: false,
    aggregateApiImplemented: true,
    dashboardUiImplemented: false,
    internalWriteRouteUsed: false,
    internalWriteRoutePath: GATEWAY_OPS_INTERNAL_WRITE_ROUTE,
    browserClientAttrsTrusted: false,
    incompleteness: { ...GATEWAY_OPS_INCOMPLETENESS_METADATA },
    readHelperImplemented: true,
    failSoft: true,
  }
}
