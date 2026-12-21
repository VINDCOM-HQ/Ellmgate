import z from "zod"
import { SessionExport } from "../schemas/session-export"
import { InternalRoute } from "./route"
import { HouseTimestamp } from "../schemas/house-timestamp"
import { AgentHarness } from "../schemas/agent-harness"

export namespace GatewayUsageApi {
  const MAX_RECORDED_DURATION_MS = 24 * 60 * 60 * 1000
  const estimate = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable()
  const recorded = z.number().int().nonnegative().max(10_000_000)

  export const GATEWAY_SUPPLIED_USAGE_SOURCES = ["evaluation"] as const

  function absentWhenNull<T extends z.ZodType>(schema: T) {
    return schema.nullish().transform((value) => value ?? undefined)
  }

  export const QuotaCheckRequest = z.strictObject({ modelId: z.string().max(255) })
  export const QuotaLimit = z.strictObject({
    name: z.string().nullable(),
    kind: z.enum(["tokens", "cost"]),
    blockedUntil: HouseTimestamp.Schema.nullable(),
  })
  export const QuotaRefusalCode = z.enum(["quota_exceeded", "account_suspended", "eval_budget_exhausted"])
  export type QuotaRefusalCode = z.infer<typeof QuotaRefusalCode>
  export const QuotaDecision = z.strictObject({
    allowed: z.boolean(),
    remainingTokens: z.number().int().nullable(),
    code: QuotaRefusalCode.nullable(),
    limit: QuotaLimit.nullable(),
  })
  export type QuotaDecision = z.infer<typeof QuotaDecision>
  export const QuotaCheckResponse = z.strictObject({ data: QuotaDecision })

  export const UsageRecordRequest = z.strictObject({
    modelId: z.string().min(1).max(255),
    providerId: z.string().min(1).max(128),
    inputTokens: recorded,
    outputTokens: recorded,
    reasoningTokens: recorded.default(0),
    cacheReadTokens: recorded.default(0),
    cacheWriteTokens: recorded.default(0),
    agentId: z.string().uuid().optional(),
    sessionId: absentWhenNull(z.string().max(255)),
    requestId: absentWhenNull(z.string().min(1).max(255)),
    durationMs: absentWhenNull(z.number().int().nonnegative().max(MAX_RECORDED_DURATION_MS)),
    clientId: z.string().min(1).max(255).nullable().optional(),
    clientType: z.string().max(32).nullable().optional(),
    usageSource: z.enum(GATEWAY_SUPPLIED_USAGE_SOURCES).optional(),
    personaName: AgentHarness.AgentName.optional(),
    occurredAt: HouseTimestamp.Schema.optional(),
    measurementSource: z.enum(["reported", "estimated", "unavailable"]).default("unavailable"),
    reservationId: absentWhenNull(z.string().uuid()),
  })
  export type UsageRecordRequest = z.infer<typeof UsageRecordRequest>
  export const UsageRecordResponse = z.strictObject({ data: z.strictObject({ duplicate: z.boolean() }) })

  export const ReserveRequest = z.strictObject({
    provider: z.string().min(1).max(128),
    model: z.string().min(1).max(256),
    estimatedInputTokens: estimate,
    estimatedOutputTokens: estimate,
  })
  export const BudgetWarning = z.strictObject({
    policyId: z.string().uuid(),
    scopeType: z.enum(["tenant", "integration_key", "user", "role", "department"]),
    periodType: z.enum(["daily", "monthly"]),
    periodStart: HouseTimestamp.Schema,
    limitKind: z.enum(["requests", "tokens", "cost"]),
  })
  export type BudgetWarning = z.infer<typeof BudgetWarning>
  export const Reservation = z.strictObject({
    reservationId: z.string().uuid(),
    requiresOutputBound: z.boolean(),
    budgetWarning: BudgetWarning.optional(),
  })
  export type Reservation = z.infer<typeof Reservation>
  export const ReserveResponse = z.strictObject({ data: Reservation })
  export const ReserveRefusalCode = z.enum(["account_suspended", "budget_exceeded", "insufficient_estimate"])
  export type ReserveRefusalCode = z.infer<typeof ReserveRefusalCode>

  export const SettleRequest = z.strictObject({
    reservationId: z.string().uuid(),
    inputTokens: estimate,
    outputTokens: estimate,
  })
  export const Settlement = z.strictObject({ idempotent: z.boolean() })
  export type Settlement = z.infer<typeof Settlement>
  export const SettleResponse = z.strictObject({ data: Settlement })
  export const SettleRefusalCode = z.enum(["actual_usage_unknown", "reservation_not_found", "settlement_conflict"])
  export type SettleRefusalCode = z.infer<typeof SettleRefusalCode>

  const Subject = z.string().min(1).max(256)
  const Groups = z.array(z.string().min(1).max(256)).max(500).default([])
  const Email = z.string().max(320).default("")

  export const SessionExportRegisterRequest = z.strictObject({
    ownerSubject: Subject,
    ownerEmail: Email,
    groups: Groups,
    title: SessionExport.Title,
    purpose: SessionExport.Purpose.default("colleague"),
    ttlDays: z.number().int().min(1).max(SessionExport.LIMITS.archiveMaxTtlDays).optional(),
    audience: SessionExport.Audience,
  })
  export const SessionExportViewer = z.strictObject({ subject: Subject, email: Email, groups: Groups })
  export const SessionExportRegistered = z.strictObject({
    data: z.strictObject({
      exportId: z.string().uuid(),
      ownerUserId: z.string().uuid(),
      purpose: SessionExport.Purpose,
      expiresAt: HouseTimestamp.Schema,
    }),
  })
  export const SessionExportAuthorization = z.strictObject({
    data: z.strictObject({
      exportId: z.string().uuid(),
      allowed: z.literal(true),
      via: z.enum(["owner", "admin", "grant"]),
      ownerUserId: z.string().uuid(),
      ownerDisplayName: z.string().nullable(),
      purpose: SessionExport.Purpose,
      expiresAt: HouseTimestamp.Schema,
    }),
  })

  export const SESSION_EXPORT_LEGAL_HOLD = "legal_hold"
  export const SESSION_EXPORT_INACTIVE = "export_inactive"
  const MAX_AUDIENCE_ENTRIES =
    SessionExport.LIMITS.maxAudienceUsers +
    SessionExport.LIMITS.maxAudienceRoles +
    SessionExport.LIMITS.maxAudienceDepartments

  export const SessionExportAudienceEntry = z.strictObject({
    kind: z.enum(["user", "role", "department"]),
    id: z.string().uuid(),
    name: z.string().max(320).nullable(),
    email: z.string().max(320).nullable(),
    includeSubDepartments: z.boolean(),
  })
  export type SessionExportAudienceEntry = z.infer<typeof SessionExportAudienceEntry>
  export const SessionExportAudienceView = z.strictObject({
    exportId: z.string().uuid(),
    purpose: SessionExport.Purpose,
    status: z.enum(["live", "expired", "revoked"]),
    expiresAt: HouseTimestamp.Schema,
    legalHold: z.boolean(),
    audience: z.array(SessionExportAudienceEntry).max(MAX_AUDIENCE_ENTRIES),
  })
  export type SessionExportAudienceView = z.infer<typeof SessionExportAudienceView>
  export const SessionExportAudienceReply = z.strictObject({ data: SessionExportAudienceView })
  export const SessionExportAudienceUpdate = z.strictObject({ audience: SessionExport.Audience })

  const gateway = (id: string, rest: Omit<InternalRoute.DefinitionInput, "id" | "caller" | "callee">) =>
    InternalRoute.define({ id: `gateway.${id}`, caller: "gateway", callee: "console", ...rest })

  const EVALUATIONS_SCHEMA = "enterprise.evaluations.gateway"

  export const routes = [
    gateway("quota.check", {
      method: "POST",
      path: "/internal/v1/gateway/users/{userId}/quota/checks",
      request: QuotaCheckRequest,
      response: QuotaCheckResponse,
      responseKind: "json",
    }),
    gateway("quota.record", {
      method: "POST",
      path: "/internal/v1/gateway/users/{userId}/quota/records",
      request: UsageRecordRequest,
      response: UsageRecordResponse,
      responseKind: "json",
      status: 202,
      idempotencyKey: true,
    }),
    gateway("quota.reserve", {
      method: "POST",
      path: "/internal/v1/gateway/users/{userId}/quota/reservations",
      request: ReserveRequest,
      response: ReserveResponse,
      responseKind: "json",
      status: 201,
      idempotencyKey: true,
    }),
    gateway("quota.settle", {
      method: "POST",
      path: "/internal/v1/gateway/users/{userId}/quota/settlements",
      request: SettleRequest,
      response: SettleResponse,
      responseKind: "json",
    }),
    gateway("integrationKeys.budgetReserve", {
      method: "POST",
      path: "/internal/v1/gateway/integration-access-keys/{keyId}/budget-reservations",
      request: ReserveRequest,
      response: ReserveResponse,
      responseKind: "json",
      status: 201,
      idempotencyKey: true,
    }),
    gateway("integrationKeys.budgetSettle", {
      method: "POST",
      path: "/internal/v1/gateway/integration-access-keys/{keyId}/budget-settlements",
      request: SettleRequest,
      response: SettleResponse,
      responseKind: "json",
    }),
    gateway("sessionExports.register", {
      method: "POST",
      path: "/internal/v1/gateway/session-exports",
      request: SessionExportRegisterRequest,
      response: SessionExportRegistered,
      responseKind: "json",
      status: 201,
      idempotencyKey: true,
    }),
    gateway("sessionExports.accessCheck", {
      method: "POST",
      path: "/internal/v1/gateway/session-exports/{exportId}/access-checks",
      request: SessionExportViewer,
      response: SessionExportAuthorization,
      responseKind: "json",
    }),
    gateway("sessionExports.delete", {
      method: "DELETE",
      path: "/internal/v1/gateway/session-exports/{exportId}",
      responseKind: "empty",
    }),
    gateway("sessionExports.audience.get", {
      method: "GET",
      path: "/internal/v1/gateway/session-exports/{exportId}/audience",
      response: SessionExportAudienceReply,
      responseKind: "json",
    }),
    gateway("sessionExports.audience.update", {
      method: "PATCH",
      path: "/internal/v1/gateway/session-exports/{exportId}/audience",
      request: SessionExportAudienceUpdate,
      response: SessionExportAudienceReply,
      responseKind: "json",
      refusals: [SESSION_EXPORT_LEGAL_HOLD, SESSION_EXPORT_INACTIVE],
    }),
    gateway("evals.claim", {
      method: "POST",
      path: "/internal/v1/gateway/evals/claims",
      responseKind: "json",
      enterpriseSchema: EVALUATIONS_SCHEMA,
    }),
    gateway("evals.runs.heartbeat", {
      method: "POST",
      path: "/internal/v1/gateway/evals/runs/{runId}/heartbeats",
      responseKind: "json",
      enterpriseSchema: EVALUATIONS_SCHEMA,
    }),
    gateway("evals.runs.results", {
      method: "POST",
      path: "/internal/v1/gateway/evals/runs/{runId}/results",
      responseKind: "json",
      status: 201,
      enterpriseSchema: EVALUATIONS_SCHEMA,
    }),
    gateway("evals.runs.finish", {
      method: "POST",
      path: "/internal/v1/gateway/evals/runs/{runId}/completion",
      responseKind: "json",
      enterpriseSchema: EVALUATIONS_SCHEMA,
    }),
  ] as const
}
