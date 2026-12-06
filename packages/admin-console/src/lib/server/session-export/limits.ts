import { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"
import { ApiError } from "#lib/server/api-utils.ts"
import { getCommandClient } from "#lib/server/redis.ts"
import { createRedisStore } from "#lib/server/redis-rate-limit-store.ts"

export const SESSION_EXPORT_RATE_LIMITS = {
  uploadPerMinute: { maxTokens: 10, refillRate: 10, refillInterval: 60_000 },
  uploadPerDay: { maxTokens: 100, refillRate: 100, refillInterval: 86_400_000 },
  readPerMinute: { maxTokens: 60, refillRate: 60, refillInterval: 60_000 },
} as const satisfies Record<string, RateLimiter.RateLimitConfig>

type Limiters = {
  uploadPerMinute: RateLimiter.Limiter
  uploadPerDay: RateLimiter.Limiter
  readPerMinute: RateLimiter.Limiter
}

function inMemoryLimiters(): Limiters {
  return {
    uploadPerMinute: RateLimiter.create(SESSION_EXPORT_RATE_LIMITS.uploadPerMinute),
    uploadPerDay: RateLimiter.create(SESSION_EXPORT_RATE_LIMITS.uploadPerDay),
    readPerMinute: RateLimiter.create(SESSION_EXPORT_RATE_LIMITS.readPerMinute),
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
        uploadPerMinute: RateLimiter.createDistributed(SESSION_EXPORT_RATE_LIMITS.uploadPerMinute, store),
        uploadPerDay: RateLimiter.createDistributed(SESSION_EXPORT_RATE_LIMITS.uploadPerDay, store),
        readPerMinute: RateLimiter.createDistributed(SESSION_EXPORT_RATE_LIMITS.readPerMinute, store),
      }
    }
  } catch {
    state.upgraded = false
  }
  return state.limiters
}

export class SessionExportRateLimited extends ApiError {
  readonly retryAfterSeconds: number
  constructor(retryAfterSeconds: number) {
    super(429, "Too many session export requests. Try again later.", "rate_limited")
    this.retryAfterSeconds = retryAfterSeconds
  }
}

function key(kind: string, tenantId: string, subject: string): string {
  return `sx:${kind}:${tenantId}:${subject}`
}

export async function consumeUploadAllowance(tenantId: string, subject: string): Promise<void> {
  const { uploadPerMinute, uploadPerDay } = await limiters()
  const minuteKey = key("up-m", tenantId, subject)
  if (!(await uploadPerMinute.consume(minuteKey))) {
    throw new SessionExportRateLimited(await uploadPerMinute.retryAfterSeconds(minuteKey))
  }
  const dayKey = key("up-d", tenantId, subject)
  if (!(await uploadPerDay.consume(dayKey))) {
    throw new SessionExportRateLimited(await uploadPerDay.retryAfterSeconds(dayKey))
  }
}

export async function consumeReadAllowance(tenantId: string, subject: string): Promise<void> {
  const { readPerMinute } = await limiters()
  const readKey = key("rd-m", tenantId, subject)
  if (!(await readPerMinute.consume(readKey))) {
    throw new SessionExportRateLimited(await readPerMinute.retryAfterSeconds(readKey))
  }
}

export function resetSessionExportLimiters(): void {
  state.limiters = inMemoryLimiters()
  state.upgraded = true
}
