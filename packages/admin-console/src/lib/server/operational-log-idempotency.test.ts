import { describe, expect, mock, test } from "bun:test"
import type Redis from "ioredis"
import { z } from "zod"
import {
  LOG_INGEST_DEDUPE_TTL_SECONDS,
  createMemoryDedupeStore,
  createRedisDedupeStore,
  fingerprint,
  ingestOnce,
  readIdempotencyKey,
  replayOnce,
  useDedupeStore,
} from "./operational-log-idempotency"

const KEY = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"
const Accepted = z.strictObject({ accepted: z.number() })
const WebReply = z.strictObject({
  accepted: z.number(),
  rejected: z.array(z.strictObject({ index: z.number(), reason: z.string() })),
})

function withKey(value: string | null): Request {
  const headers = new Headers()
  if (value !== null) headers.set("idempotency-key", value)
  return new Request("http://localhost/logs", { method: "POST", headers })
}

function fakeRedis() {
  const values = new Map<string, string>()
  const set = mock(async (key: string, value: string, _ex: string, _ttl: number, mode: string) => {
    if (mode === "NX" && values.has(key)) return null
    if (mode === "XX" && !values.has(key)) return null
    values.set(key, value)
    return "OK"
  })
  const client = {
    set,
    get: async (key: string) => values.get(key) ?? null,
    del: async (key: string) => (values.delete(key) ? 1 : 0),
  }
  return { client: client as unknown as Redis, values, set }
}

describe("Idempotency-Key header", () => {
  test("is required and must match the shared pattern", () => {
    expect(() => readIdempotencyKey(withKey(null))).toThrow(
      expect.objectContaining({ code: "idempotency_key_required" }),
    )
    for (const bad of ["short", "has space in it here", "x".repeat(129), "key/with/slashes/inside"]) {
      expect(() => readIdempotencyKey(withKey(bad))).toThrow(
        expect.objectContaining({ code: "invalid_idempotency_key" }),
      )
    }
    expect(readIdempotencyKey(withKey(KEY))).toBe(KEY)
  })
})

describe("ingestOnce", () => {
  test("stores a batch once and replays the original count for the same body", async () => {
    useDedupeStore(createMemoryDedupeStore())
    const ingest = mock(async () => 3)
    expect(await ingestOnce("gateway", KEY, "f1", ingest)).toEqual({ accepted: 3, replayed: false })
    expect(await ingestOnce("gateway", KEY, "f1", ingest)).toEqual({ accepted: 3, replayed: true })
    expect(ingest).toHaveBeenCalledTimes(1)
  })

  test("refuses the same key with a different body", async () => {
    useDedupeStore(createMemoryDedupeStore())
    await ingestOnce("gateway", KEY, "f1", async () => 1)
    await expect(ingestOnce("gateway", KEY, "f2", async () => 1)).rejects.toMatchObject({
      status: 409,
      code: "idempotency_key_reused",
    })
  })

  test("answers in progress with Retry-After while the first attempt is still storing", async () => {
    useDedupeStore(createMemoryDedupeStore())
    const gate: { release: () => void } = { release: () => {} }
    const first = ingestOnce(
      "gateway",
      KEY,
      "f1",
      () =>
        new Promise<number>((resolve) => {
          gate.release = () => resolve(2)
        }),
    )
    await expect(ingestOnce("gateway", KEY, "f1", async () => 2)).rejects.toMatchObject({
      status: 409,
      code: "idempotency_key_in_progress",
      retryAfterSeconds: 1,
    })
    gate.release()
    expect(await first).toEqual({ accepted: 2, replayed: false })
  })

  test("a failed store releases the key so the retry is stored", async () => {
    useDedupeStore(createMemoryDedupeStore())
    await expect(
      ingestOnce("gateway", KEY, "f1", async () => {
        throw new Error("database down")
      }),
    ).rejects.toThrow("database down")
    expect(await ingestOnce("gateway", KEY, "f1", async () => 4)).toEqual({ accepted: 4, replayed: false })
  })

  test("keys are scoped per caller so one caller never sees another's replay", async () => {
    useDedupeStore(createMemoryDedupeStore())
    const ingest = mock(async () => 1)
    await ingestOnce("agent:tenant:alice", KEY, "f1", ingest)
    expect(await ingestOnce("agent:tenant:bob", KEY, "f9", ingest)).toEqual({ accepted: 1, replayed: false })
    expect(ingest).toHaveBeenCalledTimes(2)
  })

  test("replays expire after the dedupe window", async () => {
    const clock = { now: 0 }
    useDedupeStore(createMemoryDedupeStore(() => clock.now))
    const ingest = mock(async () => 1)
    await ingestOnce("gateway", KEY, "f1", ingest)
    clock.now = LOG_INGEST_DEDUPE_TTL_SECONDS * 1000 + 1
    expect(await ingestOnce("gateway", KEY, "f1", ingest)).toEqual({ accepted: 1, replayed: false })
  })
})

describe("replayOnce", () => {
  test("stores a structured reply once and replays it unchanged for the same body", async () => {
    useDedupeStore(createMemoryDedupeStore())
    const reply = { accepted: 2, rejected: [{ index: 1, reason: "bad host" }] }
    const run = mock(async () => reply)
    expect(await replayOnce("gateway.webAccessEvents", KEY, "f1", WebReply, run)).toEqual({ reply, replayed: false })
    expect(await replayOnce("gateway.webAccessEvents", KEY, "f1", WebReply, run)).toEqual({ reply, replayed: true })
    expect(run).toHaveBeenCalledTimes(1)
  })

  test("refuses a reused key with a different body and keeps scopes apart", async () => {
    useDedupeStore(createMemoryDedupeStore())
    await replayOnce("gateway.audit", KEY, "f1", Accepted, async () => ({ accepted: 1 }))
    await expect(replayOnce("gateway.audit", KEY, "f2", Accepted, async () => ({ accepted: 1 }))).rejects.toMatchObject(
      {
        status: 409,
        code: "idempotency_key_reused",
      },
    )
    expect(await replayOnce("gateway.dlpEvent", KEY, "f2", Accepted, async () => ({ accepted: 1 }))).toEqual({
      reply: { accepted: 1 },
      replayed: false,
    })
  })

  test("releases the key when storing fails, so the sender can retry with the same key", async () => {
    useDedupeStore(createMemoryDedupeStore())
    await expect(
      replayOnce("gateway.audit", KEY, "f1", Accepted, async () => {
        throw new Error("store down")
      }),
    ).rejects.toThrow("store down")
    expect(await replayOnce("gateway.audit", KEY, "f1", Accepted, async () => ({ accepted: 1 }))).toEqual({
      reply: { accepted: 1 },
      replayed: false,
    })
  })
})

describe("Redis dedupe store", () => {
  test("reserves with NX and a TTL, completes with XX, and releases", async () => {
    const redis = fakeRedis()
    const store = createRedisDedupeStore(redis.client)
    expect(await store.reserve("gateway:k", "f1", 600)).toBeNull()
    expect(redis.set).toHaveBeenCalledWith("oplog:idem:gateway:k", expect.any(String), "EX", 600, "NX")
    expect(await store.reserve("gateway:k", "f1", 600)).toEqual({ fingerprint: "f1", reply: null })
    await store.complete("gateway:k", { fingerprint: "f1", reply: { accepted: 5 } }, 600)
    expect(await store.reserve("gateway:k", "f1", 600)).toEqual({ fingerprint: "f1", reply: { accepted: 5 } })
    await store.release("gateway:k")
    expect(redis.values.size).toBe(0)
  })

  test("drives ingestOnce end to end", async () => {
    useDedupeStore(createRedisDedupeStore(fakeRedis().client))
    expect(await ingestOnce("gateway", KEY, "f1", async () => 7)).toEqual({ accepted: 7, replayed: false })
    expect(await ingestOnce("gateway", KEY, "f1", async () => 7)).toEqual({ accepted: 7, replayed: true })
  })
})

test("the body fingerprint is a stable SHA-256", async () => {
  const bytes = new TextEncoder().encode('{"entries":[]}')
  expect(await fingerprint(bytes)).toBe(await fingerprint(bytes.slice()))
  expect(await fingerprint(bytes)).not.toBe(await fingerprint(new TextEncoder().encode("{}")))
})
