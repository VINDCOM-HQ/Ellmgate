import { createHash } from "node:crypto"
import type Redis from "ioredis"
import { getCommandClient } from "#lib/server/redis.ts"
import { logger } from "#lib/server/server-logger.ts"

export const ACCOUNT_LOCKOUT_THRESHOLD = 10
export const ACCOUNT_LOCKOUT_DURATION_MS = 30 * 60_000

const KEY_PREFIX = "rl:lockout:"
const MAX_MEMORY_ENTRIES = 100_000

const INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return count
`

export interface LockoutStore {
  increment(key: string, windowMs: number): Promise<number>
  exists(key: string): Promise<boolean>
  set(key: string, ttlMs: number): Promise<void>
  delete(key: string): Promise<void>
}

type MemoryEntry = { readonly count: number; readonly expiresAt: number }

export function createMemoryLockoutStore(now: () => number = Date.now): LockoutStore {
  const entries = new Map<string, MemoryEntry>()
  const live = (key: string): MemoryEntry | undefined => {
    const entry = entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= now()) {
      entries.delete(key)
      return undefined
    }
    return entry
  }
  const evictIfFull = (key: string): void => {
    if (entries.has(key) || entries.size < MAX_MEMORY_ENTRIES) return
    const oldest = entries.keys().next().value
    if (oldest !== undefined) entries.delete(oldest)
  }
  return {
    async increment(key, windowMs) {
      const current = live(key)
      const next: MemoryEntry = current
        ? { count: current.count + 1, expiresAt: current.expiresAt }
        : { count: 1, expiresAt: now() + windowMs }
      evictIfFull(key)
      entries.set(key, next)
      return next.count
    },
    async exists(key) {
      return live(key) !== undefined
    },
    async set(key, ttlMs) {
      evictIfFull(key)
      entries.set(key, { count: 1, expiresAt: now() + ttlMs })
    },
    async delete(key) {
      entries.delete(key)
    },
  }
}

export function createRedisLockoutStore(redis: Redis): LockoutStore {
  return {
    async increment(key, windowMs) {
      const count = await redis.eval(INCREMENT_SCRIPT, 1, `${KEY_PREFIX}${key}`, Math.max(1, windowMs))
      return Number(count)
    },
    async exists(key) {
      return (await redis.exists(`${KEY_PREFIX}${key}`)) > 0
    },
    async set(key, ttlMs) {
      await redis.set(`${KEY_PREFIX}${key}`, "1", "PX", Math.max(1, ttlMs))
    },
    async delete(key) {
      await redis.del(`${KEY_PREFIX}${key}`)
    },
  }
}

const memoryStore: LockoutStore = createMemoryLockoutStore()

async function activeStore(): Promise<LockoutStore> {
  try {
    const client = await getCommandClient()
    return client ? createRedisLockoutStore(client) : memoryStore
  } catch (error) {
    logger.warn("account lockout store unavailable, using in-memory store", {
      reason: error instanceof Error ? error.name : "unknown",
    })
    return memoryStore
  }
}

function accountKey(username: string): string {
  return createHash("sha256").update(username.trim().toLowerCase(), "utf8").digest("hex")
}

export type LockoutOutcome = { readonly locked: boolean; readonly failures: number }

export namespace AccountLockout {
  export async function isLocked(username: string): Promise<boolean> {
    const store = await activeStore()
    return store.exists(`lock:${accountKey(username)}`)
  }

  export async function recordFailure(username: string): Promise<LockoutOutcome> {
    const store = await activeStore()
    const key = accountKey(username)
    const failures = await store.increment(`fail:${key}`, ACCOUNT_LOCKOUT_DURATION_MS)
    if (failures < ACCOUNT_LOCKOUT_THRESHOLD) return { locked: false, failures }
    await store.set(`lock:${key}`, ACCOUNT_LOCKOUT_DURATION_MS)
    await store.delete(`fail:${key}`)
    return { locked: true, failures }
  }

  export async function clearFailures(username: string): Promise<void> {
    const store = await activeStore()
    await store.delete(`fail:${accountKey(username)}`)
  }
}
