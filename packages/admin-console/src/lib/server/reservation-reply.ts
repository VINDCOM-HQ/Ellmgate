import { z } from "zod"
import { ApiError, validationError } from "#lib/server/api-utils.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { BudgetWarning } from "#lib/server/gateway-budget-warning.ts"

const EXHAUSTED_RETRY_AFTER_SECONDS = 60

type ReserveRouteId = "gateway.quota.reserve" | "gateway.integrationKeys.budgetReserve"
type SettleRouteId = "gateway.quota.settle" | "gateway.integrationKeys.budgetSettle"

export type ReserveResult =
  | { readonly allowed: true; readonly noPolicy: true }
  | {
      readonly allowed: true
      readonly reservationId: string
      readonly requiresOutputBound: boolean
      readonly idempotent: boolean
      readonly budgetWarning?: BudgetWarning
    }
  | { readonly allowed: false; readonly reason: string }

export type SettleResult =
  | { readonly settled: true; readonly idempotent: boolean }
  | { readonly settled: false; readonly reason: string }

const RESERVE_REFUSALS: Readonly<Record<string, () => ApiError>> = {
  budget_exceeded: () =>
    new ApiError(429, "The budget or quota for this request is exhausted", "budget_exceeded", {
      retryAfterSeconds: EXHAUSTED_RETRY_AFTER_SECONDS,
    }),
  account_suspended: () => new ApiError(403, "The account is suspended", "account_suspended"),
  insufficient_token_estimate: insufficientEstimate,
  insufficient_cost_estimate: insufficientEstimate,
  idempotency_key_reused: () =>
    new ApiError(409, "This Idempotency-Key was already used for a different request", "idempotency_key_reused"),
  invalid_integration_access_key: () => new ApiError(404, "Integration access key not found", "not_found"),
}

const SETTLE_REFUSALS: Readonly<Record<string, () => ApiError>> = {
  reservation_not_found: () => new ApiError(404, "The reservation was not found", "reservation_not_found"),
  settlement_conflict: () =>
    new ApiError(409, "The reservation was already settled with different usage", "settlement_conflict"),
  actual_usage_unknown: () => new ApiError(422, "The actual usage of the request is unknown", "actual_usage_unknown"),
  invalid_actual_usage: () => validationError("inputTokens", "Actual usage must be whole non-negative numbers"),
}

function insufficientEstimate(): ApiError {
  return new ApiError(
    422,
    "The budget needs a bounded token estimate and model pricing for this request",
    "insufficient_estimate",
  )
}

const IntegrationKeyId = z.string().uuid()

export function integrationKeyIdOf(raw: string | undefined): string {
  const parsed = IntegrationKeyId.safeParse(raw)
  if (!parsed.success) throw new ApiError(404, "Integration access key not found", "not_found")
  return parsed.data
}

function unexpected(): ApiError {
  return new ApiError(500, "The reservation could not be decided")
}

export function reservationReply(routeId: ReserveRouteId, result: ReserveResult): Response {
  if (!result.allowed) throw (RESERVE_REFUSALS[result.reason] ?? unexpected)()
  if ("noPolicy" in result) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  return internalData(
    routeId,
    {
      reservationId: result.reservationId,
      requiresOutputBound: result.requiresOutputBound,
      ...(result.budgetWarning ? { budgetWarning: result.budgetWarning } : {}),
    },
    result.idempotent ? 200 : 201,
  )
}

export function settlementReply(routeId: SettleRouteId, result: SettleResult): Response {
  if (!result.settled) throw (SETTLE_REFUSALS[result.reason] ?? unexpected)()
  return internalData(routeId, { idempotent: result.idempotent })
}
