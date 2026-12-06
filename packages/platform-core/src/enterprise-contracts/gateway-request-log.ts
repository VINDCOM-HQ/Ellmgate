import { z } from "zod"

export const GATEWAY_REQUEST_LOG_FORBIDDEN_FIELDS = [
  "rawPromptBody",
  "rawCompletionBody",
  "prompt",
  "completion",
  "messages",
  "attachments",
  "toolCallArguments",
  "toolArgs",
  "providerApiKey",
  "providerSecret",
  "fullIntegrationKey",
  "igkRaw",
  "authorizationHeader",
  "rawAuthHeaders",
  "cookie",
  "cookies",
  "sessionToken",
  "refreshToken",
  "unredactedEmail",
  "rawProviderErrorBody",
  "rawProviderErrorPayload",
  "hiddenTenantId",
  "hiddenUserId",
  "hiddenModelId",
  "clientTenantId",
  "clientUserId",
  "clientModelId",
] as const

export type GatewayRequestLogForbiddenField = (typeof GATEWAY_REQUEST_LOG_FORBIDDEN_FIELDS)[number]

export const GatewayRequestLogMetricPresenceSchema = z.enum([
  "present",
  "zero",
  "unknown",
  "unavailable",
  "redacted",
  "omitted",
])

export type GatewayRequestLogMetricPresence = z.infer<typeof GatewayRequestLogMetricPresenceSchema>

export const GatewayRequestLogOptionalCountSchema = z
  .object({
    presence: GatewayRequestLogMetricPresenceSchema,
    value: z.number().nonnegative().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.presence === "present" && value.value === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "present counts require value" })
    }
    if (value.presence === "zero" && value.value !== undefined && value.value !== 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "zero presence requires value 0 or omitted" })
    }
    if (
      (value.presence === "unknown" ||
        value.presence === "unavailable" ||
        value.presence === "redacted" ||
        value.presence === "omitted") &&
      value.value !== undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "unknown/unavailable/redacted/omitted counts must not carry a numeric value",
      })
    }
  })

export type GatewayRequestLogOptionalCount = z.infer<typeof GatewayRequestLogOptionalCountSchema>

export const GatewayRequestLogOutcomeSchema = z.enum([
  "ok",
  "client_error",
  "provider_error",
  "gateway_error",
  "cancelled",
  "timeout",
  "rate_limited",
  "auth_denied",
  "policy_denied",
  "unknown",
])

export type GatewayRequestLogOutcome = z.infer<typeof GatewayRequestLogOutcomeSchema>

export const GatewayRequestLogErrorClassSchema = z.enum([
  "none",
  "validation",
  "auth",
  "rate_limit",
  "provider",
  "timeout",
  "internal",
  "cancelled",
  "entitlement",
  "capability",
  "content_policy",
  "unknown",
])

export type GatewayRequestLogErrorClass = z.infer<typeof GatewayRequestLogErrorClassSchema>

export const GatewayRequestLogRetentionClassSchema = z.enum(["ce_capped", "enterprise_long"])

export type GatewayRequestLogRetentionClass = z.infer<typeof GatewayRequestLogRetentionClassSchema>

export const GatewayRequestLogEditionSchema = z.enum(["community", "enterprise"])

export type GatewayRequestLogEdition = z.infer<typeof GatewayRequestLogEditionSchema>

export const GatewayRequestLogOmissionReasonSchema = z.enum([
  "not_applicable",
  "not_authorised",
  "redacted_by_policy",
  "unavailable",
  "client_attrs_untrusted",
  "enterprise_only",
  "retention_expired",
])

export type GatewayRequestLogOmissionReason = z.infer<typeof GatewayRequestLogOmissionReasonSchema>

export const GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES = [
  "gateway_chat",
  "gateway_chat_stream",
  "gateway_responses",
  "gateway_responses_stream",
  "gateway_embeddings",
  "gateway_native_chat",
  "gateway_native_retry",
  "gateway_native_edit",
  "gateway_session_summarize",
] as const

export const GatewayRequestLogRuntimeSourceSurfaceSchema = z.enum(GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES)

export type GatewayRequestLogRuntimeSourceSurface = z.infer<typeof GatewayRequestLogRuntimeSourceSurfaceSchema>

export const GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACE_ROUTES = {
  gateway_chat: "POST /v1/chat/completions openai stream:false",
  gateway_chat_stream: "POST /v1/chat/completions openai stream:true",
  gateway_responses: "POST /v1/responses stream:false",
  gateway_responses_stream: "POST /v1/responses stream:true",
  gateway_embeddings: "POST /v1/embeddings",
  gateway_native_chat: "POST /api/v1/sessions/{sessionId}/turns native",
  gateway_native_retry: "POST /api/v1/sessions/{sessionId}/messages/{messageId}/retries native",
  gateway_native_edit: "POST /api/v1/sessions/{sessionId}/messages/{messageId}/edits native",
  gateway_session_summarize: "POST /api/v1/sessions/{sessionId}/summaries summary call and refusals",
} as const satisfies Record<GatewayRequestLogRuntimeSourceSurface, string>

export const GatewayRequestLogSourceSurfaceSchema = z.enum([
  ...GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES,
  "gateway_proxy",
  "integration_key",
  "admin_console",
  "agent",
  "unknown",
])

export type GatewayRequestLogSourceSurface = z.infer<typeof GatewayRequestLogSourceSurfaceSchema>

export const GatewayRequestLogIdentityRefSchema = z
  .object({
    presence: z.enum(["present", "redacted", "omitted", "unavailable"]),
    safeRef: z.string().min(1).optional(),
    omissionReason: GatewayRequestLogOmissionReasonSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.presence === "present" && !value.safeRef) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "present identity refs require safeRef" })
    }
    if (value.presence !== "present" && value.safeRef) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "non-present identity refs must not expose safeRef",
      })
    }
  })

export type GatewayRequestLogIdentityRef = z.infer<typeof GatewayRequestLogIdentityRefSchema>

export const GatewayRequestLogRecordSchema = z
  .object({
    tenantId: z.string().min(1),
    requestId: z.string().min(1),
    traceId: z.string().min(1).optional(),
    recordedAt: z.string().datetime(),
    provider: z.string().min(1),
    model: z.string().min(1),
    sourceSurface: GatewayRequestLogSourceSurfaceSchema,
    integrationKeyFingerprint: z.string().min(1).optional(),
    integrationKeySafeRef: z.string().min(1).optional(),
    requester: GatewayRequestLogIdentityRefSchema.optional(),
    outcome: GatewayRequestLogOutcomeSchema,
    errorClass: GatewayRequestLogErrorClassSchema,
    errorCode: z.string().min(1).optional(),
    latencyMs: GatewayRequestLogOptionalCountSchema,
    inputTokens: GatewayRequestLogOptionalCountSchema,
    outputTokens: GatewayRequestLogOptionalCountSchema,
    totalTokens: GatewayRequestLogOptionalCountSchema,
    estimatedCostMicroCents: GatewayRequestLogOptionalCountSchema,
    cacheHit: z.boolean().optional(),
    failoverUsed: z.boolean().optional(),
    retentionClass: GatewayRequestLogRetentionClassSchema,
    retentionExpiresAt: z.string().datetime(),
    edition: GatewayRequestLogEditionSchema,
    redactionFlags: z.array(z.string().min(1)).default([]),
    omissionFlags: z.array(GatewayRequestLogOmissionReasonSchema).default([]),
    bodyPresent: z.literal(false),
    promptPresent: z.literal(false),
    completionPresent: z.literal(false),
    attachmentsPresent: z.literal(false),
    toolArgsPresent: z.literal(false),
    providerSecretsPresent: z.literal(false),
    fullIntegrationKeyPresent: z.literal(false),
    rawAuthPresent: z.literal(false),
    rawProviderErrorPresent: z.literal(false),
    clientAttrsTrusted: z.literal(false),
    crossTenantAggregate: z.literal(false),
    siemExportAllowed: z.literal(false),
    longRetentionAllowed: z.boolean(),
    requestLogRuntimeImplemented: z.literal(false),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.edition === "community" && value.retentionClass !== "ce_capped") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "community edition request logs must use ce_capped retention",
      })
    }
    if (value.edition === "community" && value.longRetentionAllowed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "community edition must not allow long retention",
      })
    }
    if (value.edition === "community" && value.siemExportAllowed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "community edition must not allow SIEM export",
      })
    }
    if (value.retentionClass === "ce_capped" && value.longRetentionAllowed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ce_capped retention cannot allow long retention",
      })
    }
  })

export type GatewayRequestLogRecord = z.infer<typeof GatewayRequestLogRecordSchema>

export const GatewayRequestLogAggregateSummarySchema = z
  .object({
    tenantId: z.string().min(1),
    from: z.string().datetime(),
    to: z.string().datetime(),
    requests: GatewayRequestLogOptionalCountSchema,
    inputTokens: GatewayRequestLogOptionalCountSchema,
    outputTokens: GatewayRequestLogOptionalCountSchema,
    totalTokens: GatewayRequestLogOptionalCountSchema,
    estimatedCostMicroCents: GatewayRequestLogOptionalCountSchema,
    errorCount: GatewayRequestLogOptionalCountSchema,
    latencyMsP50: GatewayRequestLogOptionalCountSchema.optional(),
    latencyMsP95: GatewayRequestLogOptionalCountSchema.optional(),
    latencyMsP99: GatewayRequestLogOptionalCountSchema.optional(),
    bodyPresent: z.literal(false),
    crossTenantAggregate: z.literal(false),
    replacesUsageDashboard: z.literal(false),
    deepLinkUsagePath: z.literal("/usage"),
  })
  .strict()

export type GatewayRequestLogAggregateSummary = z.infer<typeof GatewayRequestLogAggregateSummarySchema>

export const GatewayRequestLogWriteIntentSchema = z
  .object({
    tenantId: z.string().min(1),
    record: GatewayRequestLogRecordSchema,
    serverDerivedOnly: z.literal(true),
    acceptClientTenantUserModelAttrs: z.literal(false),
    writeRuntimeImplemented: z.literal(false),
  })
  .strict()

export type GatewayRequestLogWriteIntent = z.infer<typeof GatewayRequestLogWriteIntentSchema>

export const GatewayRequestLogReadQuerySchema = z
  .object({
    tenantId: z.string().min(1),
    from: z.string().datetime(),
    to: z.string().datetime(),
    limit: z.number().int().positive().max(1000).optional(),
    serverSideOnly: z.literal(true),
    tenantScoped: z.literal(true),
    featureGated: z.literal(true),
    allowCrossTenant: z.literal(false),
    allowBodyReconstruction: z.literal(false),
    allowSiemExport: z.literal(false),
    readRuntimeImplemented: z.literal(false),
  })
  .strict()

export type GatewayRequestLogReadQuery = z.infer<typeof GatewayRequestLogReadQuerySchema>

export const GATEWAY_REQUEST_LOG_CONTRACT_PLAN = {
  contractOnly: true,
  requestLogRuntimeImplemented: false,
  dbWritesOrSqlMigrationAdded: false,
  routeOrApiImplemented: false,
  dashboardUiImplemented: false,
  gatewayMetricsRuntimeImplemented: false,
  siemExportImplemented: false,
  alertingImplemented: false,
  longRetentionImplemented: false,
  abacPolicyChanged: false,
  hiveMindRuntimeChanged: false,
  gatewayCompetitivenessImplemented: false,
  ceRetentionCapped: true,
  retentionExpiryExplicit: true,
  serverSideAccessOnly: true,
  tenantScopedAccessOnly: true,
  noCrossTenantCounts: true,
  noBodyReconstruction: true,
  noCeSiemExportPath: true,
  hiveMindEnterpriseOnly: true,
  usageDashboardRemainsSeparate: true,
  usageDeepLinkPath: "/usage",
  gatewayOpsConsumesAggregatesOnly: true,
  recommendedNextBranch: "gateway-ops-dashboard-filter-hardening",
  requestLogRuntimeOneSurfaceImplemented: true,
  requestLogRuntimeOneSurfaceHardened: true,
  forbiddenFields: GATEWAY_REQUEST_LOG_FORBIDDEN_FIELDS,
} as const

export type GatewayRequestLogContractPlan = typeof GATEWAY_REQUEST_LOG_CONTRACT_PLAN

export function parseGatewayRequestLogRecord(input: unknown): GatewayRequestLogRecord {
  return GatewayRequestLogRecordSchema.parse(input)
}

export function parseGatewayRequestLogAggregateSummary(input: unknown): GatewayRequestLogAggregateSummary {
  return GatewayRequestLogAggregateSummarySchema.parse(input)
}

export function parseGatewayRequestLogWriteIntent(input: unknown): GatewayRequestLogWriteIntent {
  return GatewayRequestLogWriteIntentSchema.parse(input)
}

export function parseGatewayRequestLogReadQuery(input: unknown): GatewayRequestLogReadQuery {
  return GatewayRequestLogReadQuerySchema.parse(input)
}

export function assertNoForbiddenGatewayRequestLogFields(input: Record<string, unknown>): void {
  for (const field of GATEWAY_REQUEST_LOG_FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      throw new Error(`forbidden gateway request-log field present: ${field}`)
    }
  }
}

export function getGatewayRequestLogContractPlan(): GatewayRequestLogContractPlan {
  return GATEWAY_REQUEST_LOG_CONTRACT_PLAN
}

export function unknownCount(): GatewayRequestLogOptionalCount {
  return { presence: "unknown" }
}

export function zeroCount(): GatewayRequestLogOptionalCount {
  return { presence: "zero", value: 0 }
}

export function presentCount(value: number): GatewayRequestLogOptionalCount {
  return { presence: "present", value }
}

export function redactedCount(): GatewayRequestLogOptionalCount {
  return { presence: "redacted" }
}

export function unavailableCount(): GatewayRequestLogOptionalCount {
  return { presence: "unavailable" }
}

export const GATEWAY_REQUEST_LOG_SCHEMA_VERSION = "1" as const

export const GATEWAY_REQUEST_LOG_CE_MAX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export const GatewayRequestLogWriteHelperResultStatusSchema = z.enum([
  "inserted",
  "skipped_invalid",
  "skipped_disabled_or_unavailable",
  "skipped_duplicate",
  "failed_soft",
])

export type GatewayRequestLogWriteHelperResultStatus = z.infer<typeof GatewayRequestLogWriteHelperResultStatusSchema>

export const GatewayRequestLogWriteHelperResultSchema = z
  .object({
    status: GatewayRequestLogWriteHelperResultStatusSchema,
    reasonCode: z.string().min(1).optional(),
    requestId: z.string().min(1).optional(),
    tenantId: z.string().uuid().optional(),
    writeHelperImplemented: z.literal(true),
    gatewayRuntimeWired: z.literal(false),
    requestLogRuntimeImplemented: z.literal(false),
    readHelperImplemented: z.literal(false),
    failSoft: z.literal(true),
  })
  .strict()

export type GatewayRequestLogWriteHelperResult = z.infer<typeof GatewayRequestLogWriteHelperResultSchema>

export const GatewayRequestLogReadHelperResultStatusSchema = z.enum([
  "ok",
  "empty",
  "partial",
  "skipped_disabled_or_unavailable",
  "denied_or_invalid_scope",
  "failed_soft",
])

export type GatewayRequestLogReadHelperResultStatus = z.infer<typeof GatewayRequestLogReadHelperResultStatusSchema>

export const GatewayRequestLogBreakdownItemSchema = z
  .object({
    key: z.string().min(1),
    count: z.number().int().nonnegative(),
  })
  .strict()

export type GatewayRequestLogBreakdownItem = z.infer<typeof GatewayRequestLogBreakdownItemSchema>

export const GatewayRequestLogReadHelperSummarySchema = z
  .object({
    tenantId: z.string().uuid(),
    from: z.string().datetime(),
    to: z.string().datetime(),
    effectiveFrom: z.string().datetime(),
    effectiveTo: z.string().datetime(),
    ceMaxRetentionMs: z.literal(GATEWAY_REQUEST_LOG_CE_MAX_RETENTION_MS),
    retentionWindowClamped: z.boolean(),
    requests: GatewayRequestLogOptionalCountSchema,
    successfulRequests: GatewayRequestLogOptionalCountSchema,
    failedRequests: GatewayRequestLogOptionalCountSchema,
    deniedRequests: GatewayRequestLogOptionalCountSchema,
    unknownOutcomeRequests: GatewayRequestLogOptionalCountSchema,
    inputTokens: GatewayRequestLogOptionalCountSchema,
    outputTokens: GatewayRequestLogOptionalCountSchema,
    totalTokens: GatewayRequestLogOptionalCountSchema,
    estimatedCostMicroCents: GatewayRequestLogOptionalCountSchema,
    errorCount: GatewayRequestLogOptionalCountSchema,
    latencyMsAverage: GatewayRequestLogOptionalCountSchema.optional(),
    latencyMsP50: GatewayRequestLogOptionalCountSchema.optional(),
    latencyMsP95: GatewayRequestLogOptionalCountSchema.optional(),
    latencySupportedApproximation: z.literal(true),
    providerBreakdown: z.array(GatewayRequestLogBreakdownItemSchema),
    modelBreakdown: z.array(GatewayRequestLogBreakdownItemSchema),
    outcomeBreakdown: z.array(GatewayRequestLogBreakdownItemSchema),
    errorClassBreakdown: z.array(GatewayRequestLogBreakdownItemSchema),
    integrationKeyFingerprintBreakdown: z.array(GatewayRequestLogBreakdownItemSchema),
    cacheHitCount: GatewayRequestLogOptionalCountSchema,
    failoverUsedCount: GatewayRequestLogOptionalCountSchema,
    redactedCount: GatewayRequestLogOptionalCountSchema,
    unknownCount: GatewayRequestLogOptionalCountSchema,
    unavailableCount: GatewayRequestLogOptionalCountSchema,
    omittedCount: GatewayRequestLogOptionalCountSchema,
    completenessFlags: z.array(z.string().min(1)),
    bodyPresent: z.literal(false),
    crossTenantAggregate: z.literal(false),
    replacesUsageDashboard: z.literal(false),
    deepLinkUsagePath: z.literal("/usage"),
    siemExportAllowed: z.literal(false),
    longRetentionAllowed: z.literal(false),
  })
  .strict()

export type GatewayRequestLogReadHelperSummary = z.infer<typeof GatewayRequestLogReadHelperSummarySchema>

export const GatewayRequestLogReadHelperResultSchema = z
  .object({
    status: GatewayRequestLogReadHelperResultStatusSchema,
    reasonCode: z.string().min(1).optional(),
    summary: GatewayRequestLogReadHelperSummarySchema.optional(),
    readHelperImplemented: z.literal(true),
    writeHelperImplemented: z.literal(true),
    gatewayRuntimeWired: z.literal(false),
    requestLogRuntimeImplemented: z.literal(false),
    uiOrApiExposed: z.literal(false),
    failSoft: z.literal(true),
  })
  .strict()

export type GatewayRequestLogReadHelperResult = z.infer<typeof GatewayRequestLogReadHelperResultSchema>

export interface GatewayRequestLogWriteOptions {
  enabled?: boolean
}

export interface GatewayRequestLogReadOptions {
  enabled?: boolean
  logError?: (message: string, meta: Record<string, unknown>) => void
}

export interface GatewayRequestLogConsoleModule {
  writeGatewayRequestLog(
    input: unknown,
    options?: GatewayRequestLogWriteOptions,
  ): Promise<GatewayRequestLogWriteHelperResult>
  readGatewayRequestLogAggregate(
    input: unknown,
    options?: GatewayRequestLogReadOptions,
  ): Promise<GatewayRequestLogReadHelperResult>
}
