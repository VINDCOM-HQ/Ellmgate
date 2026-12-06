import { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"
import { getCommandClient } from "#lib/server/redis.ts"
import { createRedisStore } from "#lib/server/redis-rate-limit-store.ts"

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const GLOBAL = "global"

export function perMinute(count: number): RateLimiter.RateLimitConfig {
  return { maxTokens: count, refillRate: count, refillInterval: MINUTE_MS }
}

export function perHour(count: number): RateLimiter.RateLimitConfig {
  return { maxTokens: count, refillRate: count, refillInterval: HOUR_MS }
}

export type LimitTable<A extends string, B extends string> = Readonly<
  Record<A, Readonly<Partial<Record<B, RateLimiter.RateLimitConfig>>>>
>

export type LimitKeys<B extends string> = Readonly<Partial<Record<Exclude<B, "global">, string>>> & {
  readonly global?: boolean
}

type Limiters<A extends string, B extends string> = Readonly<
  Record<A, Readonly<Partial<Record<B, RateLimiter.Limiter>>>>
>

function build<A extends string, B extends string>(
  table: LimitTable<A, B>,
  buckets: readonly B[],
  factory: (config: RateLimiter.RateLimitConfig) => RateLimiter.Limiter,
): Limiters<A, B> {
  const actions = Object.keys(table) as A[]
  const forAction = (action: A) =>
    Object.fromEntries(
      buckets.flatMap((bucket) => {
        const config = table[action][bucket]
        return config ? [[bucket, factory(config)]] : []
      }),
    ) as Partial<Record<B, RateLimiter.Limiter>>
  return Object.fromEntries(actions.map((action) => [action, forAction(action)])) as Limiters<A, B>
}

export function createLimiterSet<A extends string, B extends string>(input: {
  readonly prefix: string
  readonly table: LimitTable<A, B>
  readonly buckets: readonly B[]
}): (action: A, keys: LimitKeys<B>) => Promise<boolean> {
  const state: { limiters: Limiters<A, B>; distributed: boolean } = {
    limiters: build(input.table, input.buckets, (config) => RateLimiter.create(config)),
    distributed: false,
  }
  const limiters = async (): Promise<Limiters<A, B>> => {
    if (state.distributed) return state.limiters
    const client = await getCommandClient()
    if (!client) return state.limiters
    const store = createRedisStore(client)
    state.limiters = build(input.table, input.buckets, (config) => RateLimiter.createDistributed(config, store))
    state.distributed = true
    return state.limiters
  }
  return async (action, keys) => {
    const set = (await limiters())[action]
    const keyed = input.buckets.flatMap((bucket) => {
      const limiter = set[bucket]
      const value = bucket === GLOBAL ? null : (keys[bucket as Exclude<B, "global">] ?? null)
      return limiter && value !== null ? [limiter.consume(`${input.prefix}:${action}:${bucket}:${value}`)] : []
    })
    if (!(await Promise.all(keyed)).every(Boolean)) return false
    const global = set[GLOBAL as B]
    return !keys.global || !global || global.consume(`${input.prefix}:${action}:global`)
  }
}
