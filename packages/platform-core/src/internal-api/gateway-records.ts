import z from "zod"
import {
  GatewayRequestLogErrorClassSchema,
  GatewayRequestLogOutcomeSchema,
  GatewayRequestLogRuntimeSourceSurfaceSchema,
} from "../enterprise-contracts/gateway-request-log"
import type { DlpEventCategory } from "../enterprise-contracts/security-policies"
import { GatewayAuditDropped } from "../schemas/gateway-audit-dropped"
import { GatewayDeviceHeartbeat } from "../schemas/gateway-device-heartbeat"
import { GatewayDeviceRefusals } from "../schemas/gateway-device-refusals"
import { McpToolCallCapture } from "../schemas/mcp-tool-call-capture"
import { ObservabilityIngestBatchSchema } from "../schemas/observability-log"
import { SessionCrypto } from "../schemas/session-crypto"
import { SessionDeleteAudit } from "../schemas/session-delete-audit"
import { SessionDownloadAudit } from "../schemas/session-download-audit"
import { SessionRetentionAudit } from "../schemas/session-retention-audit"
import { ToolApprovalAudit } from "../schemas/tool-approval-audit"
import { UsageProvisionalAudit } from "../schemas/usage-provisional-audit"
import { InternalRoute } from "./route"
import { HouseTimestamp } from "../schemas/house-timestamp"

export namespace GatewayRecordsApi {
  const MAX_ATTACHMENT_COUNT = 10_000
  const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 * 1024
  const tokens = z.number().int().nonnegative().max(10_000_000)
  const count = z.number().int().nonnegative()

  export const DLP_EVENT_CATEGORIES = [
    "secret_scanning",
    "pci",
    "pii",
    "term_masking",
    "custom_pattern",
    "injection_detection",
    "canary_token",
  ] as const satisfies readonly DlpEventCategory[]

  export const AuditEvent = z.strictObject({
    userId: z.string().uuid(),
    requestId: z.string().uuid(),
    modelId: z.string().max(255),
    providerId: z.string().max(128),
    promptTokens: tokens,
    completionTokens: tokens,
    outcome: z.enum(["success", "cancelled", "error", "policy_denied", "quota_exceeded"]),
    durationMs: z.number().int().nonnegative().max(86_400_000),
    actorEmail: z.string().max(320).optional(),
    ipAddress: z.string().max(45).optional(),
    userAgent: z.string().max(512).optional(),
    integrationKeyId: z.string().uuid().optional(),
    authMethod: z.enum(["oidc", "integration_key"]).optional(),
    wireUserHash: z
      .string()
      .length(64)
      .regex(/^[0-9a-f]+$/)
      .optional(),
    sessionId: z.string().uuid().optional(),
    llmToolCallCount: z.number().int().nonnegative().max(1000).optional(),
    attachmentCount: z.number().int().nonnegative().max(MAX_ATTACHMENT_COUNT).optional(),
    attachmentBytes: z.number().int().nonnegative().max(MAX_ATTACHMENT_BYTES).optional(),
    recordMetrics: z.boolean().default(true),
  })
  export type AuditEvent = z.infer<typeof AuditEvent>
  export const AcceptedCount = z.strictObject({ accepted: count })
  export const AcceptedResponse = z.strictObject({ data: AcceptedCount })
  export const PartialAcceptanceResponse = z.strictObject({
    data: z.strictObject({ accepted: count, rejected: count }),
  })
  export const MAX_REJECTED_ISSUES = 20
  export const MAX_REJECTED_ISSUE_TEXT = 200
  export const RejectedIssue = z.strictObject({
    path: z.string().max(MAX_REJECTED_ISSUE_TEXT),
    message: z.string().min(1).max(MAX_REJECTED_ISSUE_TEXT),
  })
  export const RejectedEntry = z.strictObject({
    index: count,
    issues: z.array(RejectedIssue).min(1).max(MAX_REJECTED_ISSUES),
  })
  export const EntryAcceptanceResponse = z.strictObject({
    data: z.strictObject({ accepted: count, rejected: z.array(RejectedEntry).max(100) }),
  })

  export const DlpEvent = z.strictObject({
    surface: z.string().min(1).max(64),
    category: z.enum(DLP_EVENT_CATEGORIES),
    action: z.enum(["block", "redact", "observe"]),
    matchCount: z.number().int().min(0).max(100_000),
    actorId: z.string().uuid().optional(),
    integrationKeyId: z.string().uuid().optional(),
    requestId: z.string().uuid().optional(),
    sessionId: z.string().uuid().optional(),
    matchedKinds: z.array(z.string().min(1).max(128)).max(100).optional(),
  })

  export const CanaryTrip = z.strictObject({
    surface: z.string().min(1).max(64),
    action: z.enum(["alert", "block"]),
    digests: z
      .array(z.string().regex(/^[0-9a-f]{64}$/))
      .min(1)
      .max(20),
    matchCount: z.number().int().min(1).max(100_000),
    actorId: z.string().uuid().optional(),
    integrationKeyId: z.string().uuid().optional(),
    requestId: z.string().uuid().optional(),
    sessionId: z.string().uuid().optional(),
  })
  export type CanaryTrip = z.infer<typeof CanaryTrip>
  export const CanaryTripAccepted = z.strictObject({
    data: z.strictObject({ accepted: count, matched: count }),
  })

  export const RequestLogEvent = z.strictObject({
    requestId: z.string().uuid(),
    traceId: z.string().min(1).max(128).optional(),
    provider: z.string().min(1).max(128),
    model: z.string().min(1).max(255),
    sourceSurface: GatewayRequestLogRuntimeSourceSurfaceSchema,
    integrationKeySafeRef: z.string().uuid().optional(),
    requesterSafeRef: z.string().uuid().optional(),
    outcome: GatewayRequestLogOutcomeSchema,
    errorClass: GatewayRequestLogErrorClassSchema,
    errorCode: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_]+$/)
      .optional(),
    latencyMs: z.number().int().nonnegative().max(86_400_000).optional(),
    inputTokens: tokens.optional(),
    outputTokens: tokens.optional(),
    totalTokens: z.number().int().nonnegative().max(20_000_000).optional(),
    failoverUsed: z.boolean().optional(),
  })

  const TraceSpanOutcome = z.enum(["success", "cancelled", "error", "policy_denied", "quota_exceeded"])
  const spanTokens = z.number().int().nonnegative().max(4_294_967_295)

  const RequestSpanAttributes = z.strictObject({
    requestId: z.string().uuid(),
    outcome: TraceSpanOutcome,
  })

  const ModelSpanAttributes = RequestSpanAttributes.extend({
    modelId: z.string().min(1).max(256),
    providerId: z.string().min(1).max(128),
    promptTokens: spanTokens,
    completionTokens: spanTokens,
    measurementSource: z.enum(["reported", "estimated"]),
    attachmentCount: z.number().int().nonnegative().max(MAX_ATTACHMENT_COUNT),
  })

  export const TraceSpanAttributes = z.union([ModelSpanAttributes, RequestSpanAttributes])
  export type TraceSpanAttributes = z.infer<typeof TraceSpanAttributes>

  export const TraceSpan = z.strictObject({
    traceId: z.string().min(1).max(64),
    spanId: z.string().min(1).max(32),
    parentSpanId: z.string().max(32).nullish(),
    name: z.string().min(1).max(255),
    kind: z.string().max(32).nullish(),
    serviceName: z.string().max(128).nullish(),
    sessionId: z.string().max(255).nullish(),
    userId: z.string().uuid().nullish(),
    startedAt: HouseTimestamp.Schema,
    endedAt: HouseTimestamp.Schema.nullish(),
    durationMs: z.number().int().nonnegative().max(86_400_000).nullish(),
    status: z.enum(["ok", "error"]),
    attributes: TraceSpanAttributes,
  })
  export const TraceSpanBatch = z.strictObject({ spans: z.array(TraceSpan).min(1).max(100) })
  export const TRACE_SPAN_BATCH_MAX_BYTES = 1_048_576

  export const WEB_ACCESS_DETAILS = [
    "policy",
    "category",
    "threat_feed",
    "unrecognised_host",
    "categories_unavailable",
    "threat_feed_unavailable",
    "dlp",
    "secret_detected",
    "observe_mode",
    "private_address",
    "fetch_failed",
    "index_unavailable",
    "rate_limited",
    "internal_error",
    "invalid_request",
    "too_many_urls",
    "arguments_too_deep",
    "unparseable_url",
  ] as const
  export const WebAccessDetail = z.enum(WEB_ACCESS_DETAILS)
  export type WebAccessDetail = z.infer<typeof WebAccessDetail>
  export const WEB_ACCESS_CATEGORY_ID = /^[a-z-]{1,40}$/
  export const WebAccessCategoryId = z.string().regex(WEB_ACCESS_CATEGORY_ID)

  export const WebAccessEventBatch = z.strictObject({
    events: z
      .array(
        z.strictObject({
          occurredAt: HouseTimestamp.Schema,
          userSubject: z.string().min(1).max(512),
          kind: z.enum(["search", "fetch", "shell_egress", "mcp"]),
          outcome: z.enum(["allowed", "blocked", "would_block", "error"]),
          host: z.string().max(1024).optional(),
          query: z.string().max(1000).optional(),
          category: z.enum(["general", "news", "science", "it"]).optional(),
          resultCount: z.number().int().min(0).max(1_000_000).optional(),
          withheldCount: z.number().int().min(0).max(1_000_000).optional(),
          detail: WebAccessDetail.optional(),
          categoryId: WebAccessCategoryId.optional(),
          clientReported: z.boolean(),
        }),
      )
      .min(1)
      .max(100),
  })

  const gateway = (id: string, rest: Omit<InternalRoute.DefinitionInput, "id" | "caller" | "callee">) =>
    InternalRoute.define({ id: `gateway.${id}`, caller: "gateway", callee: "console", ...rest })

  export const routes = [
    gateway("audit", {
      method: "POST",
      path: "/internal/v1/gateway/audit-events",
      request: AuditEvent,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("dlpEvent", {
      method: "POST",
      path: "/internal/v1/gateway/dlp-events",
      request: DlpEvent,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("canaryTrips", {
      method: "POST",
      path: "/internal/v1/gateway/canary-trips",
      request: CanaryTrip,
      response: CanaryTripAccepted,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("requestLog", {
      method: "POST",
      path: "/internal/v1/gateway/request-logs",
      request: RequestLogEvent,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("traceSpans", {
      method: "POST",
      path: "/internal/v1/gateway/trace-spans",
      request: TraceSpanBatch,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("logs", {
      method: "POST",
      path: "/internal/v1/gateway/logs",
      request: ObservabilityIngestBatchSchema,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("auditDroppedEvents", {
      method: "POST",
      path: "/internal/v1/gateway/audit-dropped-events",
      request: GatewayAuditDropped.Event,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("sessionCryptoAuditEvents", {
      method: "POST",
      path: "/internal/v1/gateway/session-crypto-audit-events",
      request: SessionCrypto.AuditEvent,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("sessionDeleteAuditEvents", {
      method: "POST",
      path: "/internal/v1/gateway/session-delete-audit-events",
      request: SessionDeleteAudit.Event,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("sessionDownloadAuditEvents", {
      method: "POST",
      path: "/internal/v1/gateway/session-download-audit-events",
      request: SessionDownloadAudit.Event,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("sessionRetentionAuditEvents", {
      method: "POST",
      path: "/internal/v1/gateway/session-retention-audit-events",
      request: SessionRetentionAudit.Event,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("toolApprovalAuditEvents", {
      method: "POST",
      path: "/internal/v1/gateway/tool-approval-audit-events",
      request: ToolApprovalAudit.Event,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("usageProvisionalAuditEvents", {
      method: "POST",
      path: "/internal/v1/gateway/usage-provisional-audit-events",
      request: UsageProvisionalAudit.Event,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("webAccessEvents", {
      method: "POST",
      path: "/internal/v1/gateway/web-access-events",
      request: WebAccessEventBatch,
      response: EntryAcceptanceResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("mcpToolCalls", {
      method: "POST",
      path: "/internal/v1/gateway/mcp-tool-calls",
      request: McpToolCallCapture.Batch,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("deviceRefusals", {
      method: "POST",
      path: "/internal/v1/gateway/device-refusals",
      request: GatewayDeviceRefusals.Batch,
      response: PartialAcceptanceResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("deviceRefusals.heartbeat", {
      method: "POST",
      path: "/internal/v1/gateway/device-refusals/heartbeats",
      request: GatewayDeviceHeartbeat.Heartbeat,
      response: AcceptedResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
  ] as const
}
