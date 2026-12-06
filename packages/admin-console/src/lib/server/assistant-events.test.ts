import { beforeEach, describe, expect, it, mock } from "bun:test"
import { createFakePubSubRedis, type FakePubSubRedis } from "#lib/server/fake-pubsub-redis.test-support.ts"

let redis: FakePubSubRedis = createFakePubSubRedis()
let redisUp = true

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => (redisUp ? redis.command : null),
  getSubscriberClient: async () => (redisUp ? redis.subscriber : null),
}))

const { emitAssistantEvent, subscribeAssistantEvents, assistantEventsDelivered } = await import(
  "#lib/server/assistant-events.ts"
)

const CALLER = { tenantId: "a1000000-0000-4000-8000-000000000001", userId: "b1000000-0000-4000-8000-000000000001" }
const OTHER_USER = { ...CALLER, userId: "b1000000-0000-4000-8000-000000000002" }
const SESSION = "c1000000-0000-4000-8000-000000000001"
const MESSAGE = "d1000000-0000-4000-8000-000000000001"

function finished(turn: number) {
  return {
    type: "session.turn.finished" as const,
    sessionId: SESSION,
    turnId: `e1000000-0000-4000-8000-00000000000${turn}`,
  }
}

function appended(delta: string) {
  return { type: "message.text.appended" as const, sessionId: SESSION, messageId: MESSAGE, delta }
}

async function delivered(): Promise<void> {
  await assistantEventsDelivered()
  await redis.settle()
}

beforeEach(() => {
  redis = createFakePubSubRedis()
  redisUp = true
})

describe("assistant events across replicas", () => {
  it("publishes each event on the user's own Redis channel", async () => {
    emitAssistantEvent(CALLER, finished(1))
    await delivered()
    expect(redis.published).toEqual([
      {
        channel: `assistant:events:${CALLER.tenantId}:${CALLER.userId}`,
        message: JSON.stringify(finished(1)),
      },
    ])
  })

  it("delivers a published event to a subscriber on any replica, in order", async () => {
    const received: unknown[] = []
    const unsubscribe = await subscribeAssistantEvents(CALLER, (event) => received.push(event))
    emitAssistantEvent(CALLER, appended("a"))
    emitAssistantEvent(CALLER, appended("b"))
    emitAssistantEvent(CALLER, finished(3))
    await delivered()
    expect(received).toEqual([appended("a"), appended("b"), finished(3)])
    unsubscribe?.()
  })

  it("never delivers another user's events", async () => {
    const received: unknown[] = []
    const unsubscribe = await subscribeAssistantEvents(CALLER, (event) => received.push(event))
    emitAssistantEvent(OTHER_USER, appended("secret"))
    await delivered()
    expect(received).toEqual([])
    unsubscribe?.()
  })

  it("shares one Redis subscription between a user's open streams and drops it when the last closes", async () => {
    const first = await subscribeAssistantEvents(CALLER, () => undefined)
    const second = await subscribeAssistantEvents(CALLER, () => undefined)
    expect(redis.subscribedChannels()).toEqual([`assistant:events:${CALLER.tenantId}:${CALLER.userId}`])
    first?.()
    expect(redis.subscribedChannels()).toHaveLength(1)
    second?.()
    expect(redis.subscribedChannels()).toEqual([])
  })

  it("ignores a channel message outside the event schema", async () => {
    const received: unknown[] = []
    const unsubscribe = await subscribeAssistantEvents(CALLER, (event) => received.push(event))
    const channel = `assistant:events:${CALLER.tenantId}:${CALLER.userId}`
    await redis.command.publish(channel, "[1,2]")
    await redis.command.publish(channel, "not json")
    await redis.command.publish(channel, JSON.stringify({ type: "session.status", sessionID: SESSION }))
    await delivered()
    expect(received).toEqual([])
    unsubscribe?.()
  })

  it("reports no subscription when Redis is not available", async () => {
    redisUp = false
    expect(await subscribeAssistantEvents(CALLER, () => undefined)).toBeNull()
  })

  it("keeps emitting after a failed publish", async () => {
    redis.failCommands(true)
    emitAssistantEvent(CALLER, appended("lost"))
    await delivered()
    redis.failCommands(false)
    emitAssistantEvent(CALLER, appended("kept"))
    await delivered()
    expect(redis.published.map((entry) => JSON.parse(entry.message).delta)).toEqual(["kept"])
  })

  it("refuses to publish an event outside the schema", async () => {
    emitAssistantEvent(CALLER, { ...appended("x"), delta: "" })
    await delivered()
    expect(redis.published).toEqual([])
  })
})
