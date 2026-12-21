import { ApiError } from "#lib/server/api-utils.ts"

export interface RecordedUsage {
  readonly userId: string
  readonly agentId: string | null
  readonly usageSource: string | null
  readonly personaName: string | null
  readonly sessionId: string | null
  readonly traceId: string | null
  readonly model: string
  readonly provider: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly measurementSource: string
  readonly reservationId: string | null
  readonly latencyMs: number | null
}

const COMPARED_FIELDS = [
  "userId",
  "agentId",
  "usageSource",
  "personaName",
  "sessionId",
  "traceId",
  "model",
  "provider",
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "measurementSource",
  "reservationId",
  "latencyMs",
] as const satisfies readonly (keyof RecordedUsage)[]

export function assertSameUsageReplay(stored: RecordedUsage, replay: RecordedUsage): void {
  const differs = COMPARED_FIELDS.some((field) => stored[field] !== replay[field])
  if (differs) {
    throw new ApiError(409, "This Idempotency-Key was already used for different usage", "idempotency_key_reused")
  }
}
