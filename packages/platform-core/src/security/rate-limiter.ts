export namespace RateLimiter {
  interface BucketState {
    tokens: number
    lastRefill: number
  }

  export interface RateLimitConfig {
    maxTokens: number
    refillRate: number
    refillInterval: number
  }

  export interface Limiter {
    consume(key: string): boolean | Promise<boolean>
    remaining(key: string): number | Promise<number>
    retryAfterSeconds(key: string): number | Promise<number>
    reset(key: string): void | Promise<void>
    cleanup(maxAge?: number): void | Promise<void>
  }

  export interface DistributedStore {
    increment(key: string, windowMs: number): Promise<number>
    delete(key: string): Promise<void>
  }

  export function createDistributed(config: RateLimitConfig, store: DistributedStore): Limiter {
    return {
      async consume(key: string): Promise<boolean> {
        const count = await store.increment(key, config.refillInterval)
        return count <= config.maxTokens
      },
      async remaining(key: string): Promise<number> {
        return config.maxTokens
      },
      async retryAfterSeconds(_key: string): Promise<number> {
        return Math.max(1, Math.ceil(config.refillInterval / 1000))
      },
      async reset(key: string): Promise<void> {
        await store.delete(key)
      },
      async cleanup(): Promise<void> {},
    }
  }

  const MAX_BUCKET_SIZE = 100_000

  export function create(config: RateLimitConfig): Limiter {
    const buckets = new Map<string, BucketState>()

    function refill(state: BucketState): BucketState {
      const now = Date.now()
      const elapsed = now - state.lastRefill
      const intervals = Math.floor(elapsed / config.refillInterval)

      if (intervals === 0) {
        return state
      }

      const tokensToAdd = intervals * config.refillRate
      return {
        tokens: Math.min(config.maxTokens, state.tokens + tokensToAdd),
        lastRefill: state.lastRefill + intervals * config.refillInterval,
      }
    }

    return {
      consume(key: string): boolean {
        const existing = buckets.get(key)
        const state = existing ? refill(existing) : { tokens: config.maxTokens, lastRefill: Date.now() }

        if (state.tokens <= 0) {
          buckets.set(key, state)
          return false
        }

        if (!existing && buckets.size >= MAX_BUCKET_SIZE) {
          const oldest = buckets.keys().next().value
          if (oldest !== undefined) buckets.delete(oldest)
        }

        buckets.set(key, { ...state, tokens: state.tokens - 1 })
        return true
      },

      remaining(key: string): number {
        const existing = buckets.get(key)
        if (!existing) return config.maxTokens
        return refill(existing).tokens
      },

      retryAfterSeconds(key: string): number {
        const existing = buckets.get(key)
        if (!existing) return 0
        const state = refill(existing)
        if (state.tokens > 0) return 0
        const msUntilRefill = config.refillInterval - (Date.now() - state.lastRefill)
        return Math.max(1, Math.ceil(msUntilRefill / 1000))
      },

      reset(key: string): void {
        buckets.delete(key)
      },

      cleanup(maxAge: number = 3600000): void {
        const now = Date.now()
        for (const [key, state] of buckets.entries()) {
          if (now - state.lastRefill > maxAge) {
            buckets.delete(key)
          }
        }
      },
    }
  }

  export const DEFAULTS = {
    api: { maxTokens: 600, refillRate: 600, refillInterval: 60_000 } as RateLimitConfig,
    bootstrap: { maxTokens: 1000, refillRate: 1000, refillInterval: 60_000 } as RateLimitConfig,
    auth: { maxTokens: 10, refillRate: 10, refillInterval: 300_000 } as RateLimitConfig,
    oauthProxy: { maxTokens: 60, refillRate: 60, refillInterval: 300_000 } as RateLimitConfig,
    heartbeat: { maxTokens: 100, refillRate: 100, refillInterval: 60_000 } as RateLimitConfig,
    configPoll: { maxTokens: 600, refillRate: 600, refillInterval: 60_000 } as RateLimitConfig,
    gateway: { maxTokens: 3000, refillRate: 3000, refillInterval: 60_000 } as RateLimitConfig,
  }
}
