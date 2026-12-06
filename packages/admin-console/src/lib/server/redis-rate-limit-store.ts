import type Redis from "ioredis"
import type { RateLimiter } from "@vindcom/platform-core/security/rate-limiter"

const KEY_PREFIX = "rl:"

const INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
else
  local ttl = redis.call('TTL', KEYS[1])
  if ttl == -1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
end
return count
`

export function createRedisStore(redis: Redis): RateLimiter.DistributedStore {
  return {
    async increment(key: string, windowMs: number): Promise<number> {
      const redisKey = `${KEY_PREFIX}${key}`
      const ttlSeconds = Math.max(1, Math.ceil(windowMs / 1000))

      const count = await redis.eval(INCREMENT_SCRIPT, 1, redisKey, ttlSeconds)

      return count as number
    },

    async delete(key: string): Promise<void> {
      await redis.del(`${KEY_PREFIX}${key}`)
    },
  }
}
