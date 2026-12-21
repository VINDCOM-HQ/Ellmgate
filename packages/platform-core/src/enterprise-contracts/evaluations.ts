import type { z } from "zod"
import type { Page } from "../http/page"
import type { ConsoleLogger } from "./console-host"
import type { CreatedOnce } from "../http/created-once"

export type EvaluationUsageCostInput = {
  readonly tenantId: string
  readonly providerId: string
  readonly modelId: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
}

export type EvaluationsGatewayRouteId =
  | "gateway.evals.claim"
  | "gateway.evals.runs.heartbeat"
  | "gateway.evals.runs.results"
  | "gateway.evals.runs.finish"

export type EvaluationsInternalData = <T>(
  routeId: EvaluationsGatewayRouteId,
  schema: z.ZodType<T>,
  data: unknown,
  headers?: Readonly<Record<string, string>>,
) => Response

export type EvaluationsConsoleHost = {
  readonly logger: ConsoleLogger
  readonly parseBody: <T>(request: Request, schema: z.ZodType<T>) => Promise<T>
  readonly parseInput: <T>(schema: z.ZodType<T>, raw: unknown) => T
  readonly paginate: Page.Paginate
  readonly createdOnce: CreatedOnce.Run
  readonly isTableMissing: (error: unknown) => boolean
  readonly csvCell: (value: string) => string
  readonly csvNumberCell: (value: number | string) => string
  readonly readLockAcquired: (rows: unknown) => boolean
  readonly evaluationsLicensed: (tenantId: string) => Promise<boolean>
  readonly isEngineBuiltInAgent: (name: string) => boolean
  readonly resolveUsageCostMicroCents: (input: EvaluationUsageCostInput) => Promise<number>
  readonly internalData: EvaluationsInternalData
}

export type EvaluationsAuditEntry = {
  readonly forceLog?: boolean
  readonly action?: string
  readonly resource?: string
  readonly resourceId?: string
  readonly details?: Record<string, unknown>
}

export type EvaluationsRouteContext = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Partial<Record<string, string>>>
  readonly tenantId: string
  readonly userId: string
  readonly audit: (status: number, entry?: EvaluationsAuditEntry) => Promise<void>
}

export type EvaluationsRouteHandler = (context: EvaluationsRouteContext) => Promise<Response>

export const EVALUATIONS_ROUTE_KEYS = [
  "eval-config",
  "evals/cases",
  "evals/cases/[id]",
  "evals/runs",
  "evals/runs/[id]",
  "evals/runs/[id]/cancellation",
  "evals/runs/[id]/comparison",
  "evals/runs/[id]/exports",
  "evals/runs/[id]/results",
  "evals/schedules",
  "evals/schedules/[id]",
  "evals/suites",
  "evals/suites/[id]",
  "evals/suites/[id]/baseline",
] as const

export type EvaluationsRouteKey = (typeof EVALUATIONS_ROUTE_KEYS)[number]

export type EvaluationsHttpMethod = "GET" | "POST" | "PATCH" | "DELETE"

export type EvaluationsRunTarget = {
  readonly tenantId: string
  readonly runId: string
}

export type EvaluationsRunHandler = (request: Request, target: EvaluationsRunTarget) => Promise<Response>

export type EvaluationsGatewayHandlers = {
  readonly claims: (request: Request) => Promise<Response>
  readonly heartbeats: EvaluationsRunHandler
  readonly results: EvaluationsRunHandler
  readonly completion: EvaluationsRunHandler
}

export type EvaluationsBudgetCheck =
  | { readonly exhausted: false }
  | { readonly exhausted: true; readonly code: "eval_budget_exhausted" }

export type EvaluationsReservationLimit = {
  readonly id: string
  readonly name: string
  readonly maxCostMicroCents: number
}

export type EvaluationsBudget = {
  readonly check: (tenantId: string, userId: string) => Promise<EvaluationsBudgetCheck>
  readonly reservationLimits: (tenantId: string, userId: string) => Promise<readonly EvaluationsReservationLimit[]>
}

export type EvaluationsBackgroundJobs = {
  readonly start: () => void
  readonly stop: () => void
}

export type EvaluationsModule = {
  readonly routes: Readonly<
    Record<EvaluationsRouteKey, Readonly<Partial<Record<EvaluationsHttpMethod, EvaluationsRouteHandler>>>>
  >
  readonly gateway: EvaluationsGatewayHandlers
  readonly budget: EvaluationsBudget
  readonly seedDefaultSuites: (tenantId: string) => Promise<boolean>
  readonly backgroundJobs: EvaluationsBackgroundJobs
}

export type CreateEvaluationsConsole = (host: EvaluationsConsoleHost) => EvaluationsModule
