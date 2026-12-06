import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { createFakePubSubRedis, type FakePubSubRedis } from "#lib/server/fake-pubsub-redis.test-support.ts"

let redis: FakePubSubRedis = createFakePubSubRedis()
let redisUp = true

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => (redisUp ? redis.command : null),
  getSubscriberClient: async () => (redisUp ? redis.subscriber : null),
}))

const { cancelAssistantTurn, claimAssistantTurn, isAssistantTurnActive, assistantTurnKey, ASSISTANT_TURN_TTL_MS } =
  await import("#lib/server/assistant-turns.ts")

const SCOPE = {
  tenantId: "a1000000-0000-4000-8000-000000000001",
  userId: "b1000000-0000-4000-8000-000000000001",
  sessionId: "c1000000-0000-4000-8000-000000000001",
}
const OTHER_SESSION = { ...SCOPE, sessionId: "c1000000-0000-4000-8000-000000000002" }
const OTHER_USER = { ...SCOPE, userId: "b1000000-0000-4000-8000-000000000002" }
const REMOTE_REPLICA = "d1000000-0000-4000-8000-000000000001"
const REMOTE_TURN = "e1000000-0000-4000-8000-000000000001"

async function refusal(run: () => Promise<unknown>): Promise<ApiError> {
  try {
    await run()
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
  throw new Error("expected a refusal")
}

function remoteRecord(): string {
  return JSON.stringify({ turnId: REMOTE_TURN, replicaId: REMOTE_REPLICA, startedAt: 1 })
}

beforeEach(() => {
  redis = createFakePubSubRedis()
  redisUp = true
})

describe("claiming an assistant turn", () => {
  it("records the active turn in Redis with an expiry", async () => {
    const turn = await claimAssistantTurn(SCOPE)
    expect(await isAssistantTurnActive(SCOPE)).toBe(true)
    expect(redis.ttlOf(assistantTurnKey(SCOPE))).toBeGreaterThan(0)
    expect(redis.ttlOf(assistantTurnKey(SCOPE))).toBeLessThanOrEqual(ASSISTANT_TURN_TTL_MS)
    await turn.release()
  })

  it("refuses a second turn in the same session with 409 session_busy, even from another replica", async () => {
    redis.put(assistantTurnKey(SCOPE), remoteRecord())
    const error = await refusal(() => claimAssistantTurn(SCOPE))
    expect(error.status).toBe(409)
    expect(error.code).toBe("session_busy")
    expect(error.details).toEqual({ sessionId: SCOPE.sessionId })
  })

  it("lets turns run at once in different sessions and for different users", async () => {
    const first = await claimAssistantTurn(SCOPE)
    const second = await claimAssistantTurn(OTHER_SESSION)
    const third = await claimAssistantTurn(OTHER_USER)
    expect(first.turnId).not.toBe(second.turnId)
    await Promise.all([first.release(), second.release(), third.release()])
  })

  it("frees the session on release so the next turn can start", async () => {
    const turn = await claimAssistantTurn(SCOPE)
    await turn.release()
    expect(await isAssistantTurnActive(SCOPE)).toBe(false)
    const next = await claimAssistantTurn(SCOPE)
    await next.release()
  })

  it("never removes a newer turn's record when an expired turn releases late", async () => {
    const turn = await claimAssistantTurn(SCOPE)
    redis.put(assistantTurnKey(SCOPE), remoteRecord())
    await turn.release()
    expect(await isAssistantTurnActive(SCOPE)).toBe(true)
  })

  it("stops listening for cancellations once every turn on this replica is released", async () => {
    const turn = await claimAssistantTurn(SCOPE)
    expect(redis.subscribedChannels()).toHaveLength(1)
    await turn.release()
    expect(redis.subscribedChannels()).toEqual([])
  })

  it("answers 503 with Retry-After when Redis is not available", async () => {
    redisUp = false
    const error = await refusal(() => claimAssistantTurn(SCOPE))
    expect(error.status).toBe(503)
    expect(error.retryAfterSeconds).toBeGreaterThan(0)
  })

  it("answers 503 and holds nothing when the cancellation channel cannot be opened", async () => {
    redis.failSubscribe(true)
    expect((await refusal(() => claimAssistantTurn(SCOPE))).status).toBe(503)
    redis.failSubscribe(false)
    expect(await isAssistantTurnActive(SCOPE)).toBe(false)
  })
})

describe("cancelling an assistant turn", () => {
  it("reports not_found when no turn is running", async () => {
    expect(await cancelAssistantTurn(SCOPE, REMOTE_TURN)).toEqual({ kind: "not_found" })
  })

  it("reports not_found and aborts nothing when the turn id names an earlier turn", async () => {
    const turn = await claimAssistantTurn(SCOPE)
    expect(await cancelAssistantTurn(SCOPE, REMOTE_TURN)).toEqual({ kind: "not_found" })
    await redis.settle()
    expect(turn.signal.aborted).toBe(false)
    await turn.release()
  })

  it("aborts a turn running on this replica through the owner's channel", async () => {
    const turn = await claimAssistantTurn(SCOPE)
    const outcome = await cancelAssistantTurn(SCOPE, turn.turnId)
    expect(outcome).toEqual({ kind: "accepted", turnId: turn.turnId, orphaned: false })
    await redis.settle()
    expect(turn.signal.aborted).toBe(true)
    await turn.release()
  })

  it("does not abort another session's turn", async () => {
    const turn = await claimAssistantTurn(SCOPE)
    const other = await claimAssistantTurn(OTHER_SESSION)
    await cancelAssistantTurn(SCOPE, turn.turnId)
    await redis.settle()
    expect(turn.signal.aborted).toBe(true)
    expect(other.signal.aborted).toBe(false)
    await Promise.all([turn.release(), other.release()])
  })

  it("sends the cancellation to the replica that owns the turn and leaves its record for it to clear", async () => {
    redis.put(assistantTurnKey(SCOPE), remoteRecord())
    const received: string[] = []
    redis.attachRemote(`assistant:turn-cancellations:${REMOTE_REPLICA}`, (message) => received.push(message))
    const outcome = await cancelAssistantTurn(SCOPE, REMOTE_TURN)
    expect(outcome).toEqual({ kind: "accepted", turnId: REMOTE_TURN, orphaned: false })
    await redis.settle()
    expect(received.map((message) => JSON.parse(message))).toEqual([{ turnId: REMOTE_TURN }])
    expect(await isAssistantTurnActive(SCOPE)).toBe(true)
  })

  it("clears the record of a turn whose replica is gone", async () => {
    redis.put(assistantTurnKey(SCOPE), remoteRecord())
    const outcome = await cancelAssistantTurn(SCOPE, REMOTE_TURN)
    expect(outcome).toEqual({ kind: "accepted", turnId: REMOTE_TURN, orphaned: true })
    expect(await isAssistantTurnActive(SCOPE)).toBe(false)
  })

  it("clears an unreadable record and reports not_found", async () => {
    redis.put(assistantTurnKey(SCOPE), "not json")
    expect(await cancelAssistantTurn(SCOPE, REMOTE_TURN)).toEqual({ kind: "not_found" })
    expect(await isAssistantTurnActive(SCOPE)).toBe(false)
  })

  it("answers 503 when Redis is not available", async () => {
    redisUp = false
    expect((await refusal(() => cancelAssistantTurn(SCOPE, REMOTE_TURN))).status).toBe(503)
  })
})
