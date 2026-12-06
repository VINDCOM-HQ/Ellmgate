import { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"
import { getCommandClient } from "#lib/server/redis.ts"
import { createRedisStore } from "#lib/server/redis-rate-limit-store.ts"
import { logger } from "#lib/server/server-logger.ts"

const TEN_MINUTES_MS = 10 * 60_000
const DEBOUNCE_PREFIX = "mail-debounce:"
const MEMORY_DEBOUNCE_MAX = 10_000

export const MAIL_SEND_LIMIT: RateLimiter.RateLimitConfig = {
  maxTokens: 30,
  refillRate: 30,
  refillInterval: TEN_MINUTES_MS,
}

export const MAIL_TEST_LIMIT: RateLimiter.RateLimitConfig = {
  maxTokens: 5,
  refillRate: 5,
  refillInterval: TEN_MINUTES_MS,
}

export type LimitVerdict = { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number }

export type DebounceRedis = {
  readonly set: (key: string, value: string, px: "PX", ttlMs: number, nx: "NX") => Promise<"OK" | null>
}

export type MailLimits = {
  readonly consumeSend: (tenantId: string) => Promise<LimitVerdict>
  readonly consumeTest: (tenantId: string, userId: string) => Promise<LimitVerdict>
  readonly claim: (key: string, ttlMs: number) => Promise<boolean>
}

function limiterOf(
  config: RateLimiter.RateLimitConfig,
  store: RateLimiter.DistributedStore | null,
): RateLimiter.Limiter {
  return store ? RateLimiter.createDistributed(config, store) : RateLimiter.create(config)
}

async function verdict(limiter: RateLimiter.Limiter, key: string): Promise<LimitVerdict> {
  if (await limiter.consume(key)) return { allowed: true }
  return { allowed: false, retryAfterSeconds: Math.max(1, await limiter.retryAfterSeconds(key)) }
}

function memoryClaims(nowMs: () => number): (key: string, ttlMs: number) => boolean {
  const expiries = new Map<string, number>()
  return (key, ttlMs) => {
    const now = nowMs()
    if (expiries.size >= MEMORY_DEBOUNCE_MAX) {
      for (const [stored, expiry] of expiries) if (expiry <= now) expiries.delete(stored)
    }
    const expiry = expiries.get(key)
    if (expiry !== undefined && expiry > now) return false
    expiries.set(key, now + ttlMs)
    return true
  }
}

export function createMailLimits(
  redis: DebounceRedis | null,
  nowMs: () => number = Date.now,
  store: RateLimiter.DistributedStore | null = null,
): MailLimits {
  const sends = limiterOf(MAIL_SEND_LIMIT, store)
  const tests = limiterOf(MAIL_TEST_LIMIT, store)
  const inMemory = memoryClaims(nowMs)
  return {
    consumeSend: (tenantId) => verdict(sends, `mail:send:${tenantId}`),
    consumeTest: (tenantId, userId) => verdict(tests, `mail:test:${tenantId}:${userId}`),
    claim: async (key, ttlMs) => {
      if (!redis) return inMemory(key, ttlMs)
      try {
        return (await redis.set(`${DEBOUNCE_PREFIX}${key}`, "1", "PX", ttlMs, "NX")) === "OK"
      } catch {
        logger.warn("mail debounce could not reach Redis; using this replica's memory")
        return inMemory(key, ttlMs)
      }
    },
  }
}

let shared: Promise<MailLimits> | null = null

async function buildShared(): Promise<MailLimits> {
  const client = await getCommandClient().catch(() => null)
  if (!client) return createMailLimits(null)
  const redis: DebounceRedis = { set: (key, value, px, ttlMs, nx) => client.set(key, value, px, ttlMs, nx) }
  return createMailLimits(redis, Date.now, createRedisStore(client))
}

export function mailLimits(): Promise<MailLimits> {
  shared ??= buildShared()
  return shared
}
