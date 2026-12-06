import { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"
import { ApiError } from "#lib/server/api-utils.ts"
import { getCommandClient } from "#lib/server/redis.ts"
import { createRedisStore } from "#lib/server/redis-rate-limit-store.ts"

export const OPERATIONAL_LOG_RATE_LIMITS = {
  agentBatchesPerMinute: { maxTokens: 60, refillRate: 60, refillInterval: 60_000 },
  tenantBatchesPerMinute: { maxTokens: 1200, refillRate: 1200, refillInterval: 60_000 },
  gatewayBatchesPerMinute: { maxTokens: 600, refillRate: 600, refillInterval: 60_000 },
} as const satisfies Record<string, RateLimiter.RateLimitConfig>

type Limiters = {
  agentBatchesPerMinute: RateLimiter.Limiter
  tenantBatchesPerMinute: RateLimiter.Limiter
  gatewayBatchesPerMinute: RateLimiter.Limiter
}

function inMemoryLimiters(): Limiters {
  return {
    agentBatchesPerMinute: RateLimiter.create(OPERATIONAL_LOG_RATE_LIMITS.agentBatchesPerMinute),
    tenantBatchesPerMinute: RateLimiter.create(OPERATIONAL_LOG_RATE_LIMITS.tenantBatchesPerMinute),
    gatewayBatchesPerMinute: RateLimiter.create(OPERATIONAL_LOG_RATE_LIMITS.gatewayBatchesPerMinute),
  }
}

const state: { limiters: Limiters; upgraded: boolean } = { limiters: inMemoryLimiters(), upgraded: false }

async function limiters(): Promise<Limiters> {
  if (state.upgraded) return state.limiters
  state.upgraded = true
  try {
    const client = await getCommandClient()
    if (client) {
      const store = createRedisStore(client)
      state.limiters = {
        agentBatchesPerMinute: RateLimiter.createDistributed(OPERATIONAL_LOG_RATE_LIMITS.agentBatchesPerMinute, store),
        tenantBatchesPerMinute: RateLimiter.createDistributed(
          OPERATIONAL_LOG_RATE_LIMITS.tenantBatchesPerMinute,
          store,
        ),
        gatewayBatchesPerMinute: RateLimiter.createDistributed(
          OPERATIONAL_LOG_RATE_LIMITS.gatewayBatchesPerMinute,
          store,
        ),
      }
    }
  } catch {
    state.upgraded = false
  }
  return state.limiters
}

export class OperationalLogRateLimited extends ApiError {
  constructor(retryAfterSeconds: number) {
    super(429, "Too many log batches. Try again later.", "rate_limited", { retryAfterSeconds })
  }
}

async function consume(limiter: RateLimiter.Limiter, key: string): Promise<void> {
  if (await limiter.consume(key)) return
  throw new OperationalLogRateLimited(await limiter.retryAfterSeconds(key))
}

export async function consumeAgentLogAllowance(tenantId: string, subject: string): Promise<void> {
  const { agentBatchesPerMinute, tenantBatchesPerMinute } = await limiters()
  await consume(agentBatchesPerMinute, `oplog:agent:${tenantId}:${subject}`)
  await consume(tenantBatchesPerMinute, `oplog:tenant:${tenantId}`)
}

export async function consumeGatewayLogAllowance(): Promise<void> {
  const { gatewayBatchesPerMinute } = await limiters()
  await consume(gatewayBatchesPerMinute, "oplog:gateway")
}

export function resetOperationalLogLimiters(): void {
  state.limiters = inMemoryLimiters()
  state.upgraded = true
}
