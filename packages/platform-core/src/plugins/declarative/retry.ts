import { cappedRetryAfterMs, exponentialBackoffMs, headerValue, isIdempotentMethod } from "../../api/retry-policy"
import type { HttpRequest } from "./schema"

export const MAX_BACKOFF_MS = 10_000

const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504])

export type RetryOutcome =
  | { kind: "response"; status: number; headers: Readonly<Record<string, unknown>> }
  | { kind: "error" }

export function mayRetry(request: Pick<HttpRequest, "method" | "retry">): boolean {
  if (!request.retry) return false
  return isIdempotentMethod(request.method) || request.retry.idempotencyHeader !== undefined
}

export function retryWaitMs(
  request: Pick<HttpRequest, "method" | "retry">,
  attempt: number,
  outcome: RetryOutcome,
  nowMs: number,
  random: () => number = Math.random,
): number | null {
  const retry = request.retry
  if (!retry || attempt >= retry.attempts || !mayRetry(request)) return null
  if (outcome.kind === "response" && !RETRYABLE_STATUSES.has(outcome.status)) return null
  const backoff = exponentialBackoffMs(attempt, retry.backoffMs ?? 0, MAX_BACKOFF_MS, random)
  if (outcome.kind === "error") return backoff
  return cappedRetryAfterMs(headerValue(outcome.headers, "retry-after"), nowMs) ?? backoff
}

export function withIdempotencyKey(
  headers: Readonly<Record<string, string>>,
  request: Pick<HttpRequest, "retry">,
  newKey: () => string,
): Record<string, string> {
  const name = request.retry?.idempotencyHeader
  if (!name || headerValue(headers, name) !== undefined) return { ...headers }
  return { ...headers, [name]: newKey() }
}
