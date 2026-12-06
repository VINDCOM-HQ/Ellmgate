import { beforeEach, describe, expect, it, mock } from "bun:test"
import { z } from "zod"
import { createFakePubSubRedis, type FakePubSubRedis } from "#lib/server/fake-pubsub-redis.test-support.ts"

let redis: FakePubSubRedis = createFakePubSubRedis()
let redisUp = true

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => (redisUp ? redis.command : null),
  getSubscriberClient: async () => (redisUp ? redis.subscriber : null),
}))

const { acceptOnce, assistantIdempotencyKey, requestFingerprint, ASSISTANT_IDEMPOTENCY_TTL_SECONDS } = await import(
  "#lib/server/assistant-idempotency.ts"
)

const CALLER = { tenantId: "a1000000-0000-4000-8000-000000000001", userId: "b1000000-0000-4000-8000-000000000001" }
const OTHER_USER = { ...CALLER, userId: "b1000000-0000-4000-8000-000000000002" }
const KEY = "key-0123456789abcdef"
const Result = z.strictObject({ turnId: z.string() })

async function refusal(run: () => Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await run()
  } catch (error) {
    return error as { status: number; code?: string }
  }
  throw new Error("expected a refusal")
}

beforeEach(() => {
  redis = createFakePubSubRedis()
  redisUp = true
})

describe("acceptOnce", () => {
  it("accepts a first request and stores its result for ten minutes", async () => {
    const outcome = await acceptOnce(CALLER, KEY, "fp-1", Result, async () => ({ turnId: "t-1" }))
    expect(outcome).toEqual({ result: { turnId: "t-1" }, replayed: false })
    const ttl = redis.ttlOf(assistantIdempotencyKey(CALLER, KEY))
    expect(ttl).toBeGreaterThan((ASSISTANT_IDEMPOTENCY_TTL_SECONDS - 5) * 1000)
  })

  it("replays the original result for the same key and body without running again", async () => {
    const runs: string[] = []
    await acceptOnce(CALLER, KEY, "fp-1", Result, async () => {
      runs.push("first")
      return { turnId: "t-1" }
    })
    const replay = await acceptOnce(CALLER, KEY, "fp-1", Result, async () => {
      runs.push("second")
      return { turnId: "t-2" }
    })
    expect(replay).toEqual({ result: { turnId: "t-1" }, replayed: true })
    expect(runs).toEqual(["first"])
  })

  it("answers 409 idempotency_key_reused for the same key with a different body", async () => {
    await acceptOnce(CALLER, KEY, "fp-1", Result, async () => ({ turnId: "t-1" }))
    const error = await refusal(() => acceptOnce(CALLER, KEY, "fp-2", Result, async () => ({ turnId: "t-2" })))
    expect(error).toMatchObject({ status: 409, code: "idempotency_key_reused" })
  })

  it("answers 409 idempotency_key_in_progress while the first request is still being accepted", async () => {
    let release: () => void = () => undefined
    const first = acceptOnce(CALLER, KEY, "fp-1", Result, async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { turnId: "t-1" }
    })
    await Promise.resolve()
    const error = await refusal(() => acceptOnce(CALLER, KEY, "fp-1", Result, async () => ({ turnId: "t-2" })))
    expect(error).toMatchObject({ status: 409, code: "idempotency_key_in_progress", retryAfterSeconds: 1 })
    release()
    await first
  })

  it("forgets the key when the request fails so a retry can run", async () => {
    await refusal(() =>
      acceptOnce(CALLER, KEY, "fp-1", Result, async () => {
        throw new Error("refused")
      }),
    )
    const retry = await acceptOnce(CALLER, KEY, "fp-1", Result, async () => ({ turnId: "t-2" }))
    expect(retry).toEqual({ result: { turnId: "t-2" }, replayed: false })
  })

  it("keeps each user's keys apart", async () => {
    await acceptOnce(CALLER, KEY, "fp-1", Result, async () => ({ turnId: "t-1" }))
    const other = await acceptOnce(OTHER_USER, KEY, "fp-9", Result, async () => ({ turnId: "t-9" }))
    expect(other).toEqual({ result: { turnId: "t-9" }, replayed: false })
  })

  it("answers 503 when Redis is not available", async () => {
    redisUp = false
    const error = await refusal(() => acceptOnce(CALLER, KEY, "fp-1", Result, async () => ({ turnId: "t-1" })))
    expect(error).toMatchObject({ status: 503, code: "service_unavailable" })
  })
})

describe("requestFingerprint", () => {
  it("is stable for the same parts and differs when any part changes", async () => {
    expect(await requestFingerprint(["s", "b"])).toBe(await requestFingerprint(["s", "b"]))
    expect(await requestFingerprint(["s", "b"])).not.toBe(await requestFingerprint(["s", "c"]))
    expect(await requestFingerprint(["sb", ""])).not.toBe(await requestFingerprint(["s", "b"]))
  })
})
