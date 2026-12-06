import type { z } from "zod"
import type { ObservabilityRetention } from "../schemas/observability-retention"
import type { ConsoleLogger } from "./console-host"
import type { InternalRoute } from "../internal-api/route"
import type { Page } from "../http/page"
import type { CreatedOnce } from "../http/created-once"

export type ObservabilityAccessView = {
  readonly allowedDepartmentIds: string[] | null
  readonly canViewContent: boolean
}

export type ObservabilityEvidenceView = {
  readonly canViewLogs: boolean
  readonly canViewFullAudit: boolean
}

export type ObservabilityAuditEntry = {
  readonly resource?: string
  readonly resourceId?: string
  readonly action?: string
  readonly details?: Record<string, unknown>
}

export type ObservabilityRouteContext = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Partial<Record<string, string>>>
  readonly tenantId: string
  readonly userId: string
  readonly email: string
  readonly permissionFlags: () => Promise<Readonly<Record<string, boolean>>>
  readonly observabilityAccess: () => Promise<ObservabilityAccessView>
  readonly evidenceAccess: () => Promise<ObservabilityEvidenceView>
  readonly audit: (status: number, entry: ObservabilityAuditEntry) => Promise<void>
}

export type ObservabilityRouteHandler = (context: ObservabilityRouteContext) => Promise<Response>

export type ObservabilityMetricSample = {
  readonly tenantId?: string | null
  readonly serviceName: string
  readonly metricName: string
  readonly labels?: Record<string, string>
  readonly value: number
}

export type ObservabilityAuditGapSummary = {
  readonly deviceCount: number
  readonly gapCount: number
  readonly missingEventCount: number
}

export type ObservabilityDailyMetricQuery = {
  readonly tenantId: string
  readonly metric: string
  readonly serviceName?: string
  readonly days?: number
}

export type ObservabilityMetricPoint = {
  readonly bucket: string
  readonly value: number
}

export type StoredObservabilityRetentionPolicy = {
  readonly policy: ObservabilityRetention.Policy
  readonly configured: boolean
  readonly updatedAt: string | null
}

export type ObservabilityRetentionRowView = {
  readonly applicationLogDays: number
  readonly traceSpanDays: number
  readonly auditTrailDays: number
}

export type ObservabilityAuditDiff = {
  readonly before: Record<string, unknown> | null
  readonly after: Record<string, unknown> | null
  readonly changed: readonly string[]
}

export type ObservabilityConsoleHost<Sql = unknown> = {
  readonly logger: ConsoleLogger
  readonly auditDiff: (
    before: object | null | undefined,
    after: object | null | undefined,
    keys: readonly string[],
  ) => ObservabilityAuditDiff
  readonly parseBody: <T>(request: Request, schema: z.ZodType<T>) => Promise<T>
  readonly parseInput: <T>(schema: z.ZodType<T>, raw: unknown) => T
  readonly usageDepartmentCondition: (allowedDepartmentIds: string[] | null) => Sql | undefined
  readonly listUserIdsInDepartments: (tenantId: string, allowedDepartmentIds: string[]) => Promise<string[]>
  readonly projectAuditDetailsForMetadata: (details: unknown) => Record<string, unknown> | null
  readonly presentAuditRows: <T extends { details: unknown }>(
    rows: readonly T[],
    canViewFullAudit: boolean,
  ) => readonly unknown[]
  readonly integrationAgentType: string
  readonly tokenUsageSources: { readonly webui: string; readonly consoleAssistant: string }
  readonly isAdminConsoleChatSessionId: (sessionId: string, usageSource: string | null | undefined) => boolean
  readonly loadContentRedactor: () => Promise<(content: string) => string>
  readonly systemAuditActorId: string
  readonly recordMetricSample: (sample: ObservabilityMetricSample) => Promise<void>
  readonly queryAuditGapSummary: (
    tenantId: string,
    options: { readonly windowMinutes: number },
  ) => Promise<ObservabilityAuditGapSummary>
  readonly microCentsPerUsd: number
  readonly gatewayNonErrorOutcomes: readonly string[]
  readonly countStaleAgents: (agents: ReadonlyArray<{ readonly lastHeartbeatAt: string | Date | null }>) => number
  readonly shouldUseDailyRollup: (days: number) => boolean
  readonly queryDailyMetricTimeSeries: (input: ObservabilityDailyMetricQuery) => Promise<ObservabilityMetricPoint[]>
  readonly withTelemetrySystemDb: <T>(run: () => Promise<T>) => Promise<T>
  readonly encryptionKey: () => string
  readonly gatewayServiceTarget: () => InternalRoute.ServiceTarget
  readonly houseHeaders: () => Readonly<Record<string, string>>
  readonly withAdvisoryLock: (key: number, run: () => Promise<void>) => Promise<boolean>
  readonly alertsLicensed: (tenantId: string) => Promise<boolean>
  readonly loadRetentionPolicy: (tenantId: string) => Promise<StoredObservabilityRetentionPolicy>
  readonly retentionPolicyFromRow: (row: ObservabilityRetentionRowView | undefined) => ObservabilityRetention.Policy
  readonly paginate: Page.Paginate
  readonly createdOnce: CreatedOnce.Run
  readonly keysetPage: <T>(rows: readonly T[], limit: number, options: Page.Options<T>) => Page.List<T>
  readonly decodePageCursor: (cursor: string, kind: string) => Page.Key
}

export type AssistantSessionActivityQuery = {
  readonly tenantId: string
  readonly days: number
  readonly limit: number
  readonly allowedDepartmentIds: string[] | null
}

export type AssistantSessionActivityRow = {
  readonly sessionId: string | null
  readonly usageSource: string | null
  readonly userId: string
  readonly userEmail: string | null
  readonly requestCount: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costMicroCents: number
  readonly lastSeen: string
  readonly models: string
}

export type ObservabilityExploreQuery = {
  readonly tenantId: string
  readonly query: string
  readonly days?: number
  readonly allowedDepartmentIds?: string[] | null
  readonly canViewLogs?: boolean
  readonly canViewFullAudit?: boolean
}

export type ObservabilityExploreResult = {
  readonly query: string
  readonly from: string
  readonly days: number
  readonly sessions: readonly unknown[]
  readonly traces: readonly unknown[]
  readonly logs: readonly unknown[]
  readonly audit: readonly unknown[]
  readonly users: readonly unknown[]
  readonly usage: readonly unknown[]
}

export type ObservabilityConsoleModule = {
  readonly sessions: {
    readonly list: ObservabilityRouteHandler
    readonly detail: ObservabilityRouteHandler
    readonly messages: ObservabilityRouteHandler
    readonly assistantActivity: (query: AssistantSessionActivityQuery) => Promise<AssistantSessionActivityRow[]>
  }
  readonly traces: {
    readonly detail: ObservabilityRouteHandler
  }
  readonly metrics: {
    readonly query: ObservabilityRouteHandler
  }
  readonly alerts: {
    readonly rules: {
      readonly list: ObservabilityRouteHandler
      readonly create: ObservabilityRouteHandler
      readonly detail: ObservabilityRouteHandler
      readonly update: ObservabilityRouteHandler
      readonly remove: ObservabilityRouteHandler
    }
    readonly events: {
      readonly list: ObservabilityRouteHandler
      readonly resolve: ObservabilityRouteHandler
    }
    readonly evaluate: ObservabilityRouteHandler
  }
  readonly explore: {
    readonly search: ObservabilityRouteHandler
    readonly query: (query: ObservabilityExploreQuery) => Promise<ObservabilityExploreResult>
  }
  readonly logs: {
    readonly query: ObservabilityRouteHandler
  }
  readonly retentionPolicy: {
    readonly get: ObservabilityRouteHandler
    readonly save: ObservabilityRouteHandler
  }
  readonly backgroundJobs: {
    readonly start: () => void
    readonly stop: () => void
  }
}

export type CreateObservabilityConsole<Sql = unknown> = (
  host: ObservabilityConsoleHost<Sql>,
) => ObservabilityConsoleModule
