import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"
import { bindRequestClientAddress } from "#lib/server/client-address.ts"

const strings = new Map<string, string>()
const hashes = new Map<string, Map<string, string>>()

const redis = {
  set: async (key: string, value: string) => {
    strings.set(key, value)
    return "OK"
  },
  get: async (key: string) => strings.get(key) ?? null,
  hset: async (key: string, field: string, value: string) => {
    const hash = hashes.get(key) ?? new Map<string, string>()
    hashes.set(key, new Map([...hash, [field, value]]))
    return 1
  },
  hgetall: async (key: string) => Object.fromEntries(hashes.get(key) ?? new Map()),
  hlen: async (key: string) => hashes.get(key)?.size ?? 0,
  hdel: async () => 0,
  expire: async () => 1,
}

mock.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => redis }))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined },
}))

const { readGatewayFeedStatus, recordGatewayFeedPoll } = await import("./gateway-feed-poll")
const { allRecentPollersEnforce, DEVICE_ENFORCEMENT_CAPABILITY, readGatewayPollers, recordGatewayPoller } =
  await import("./gateway-pollers")

const REPLICA = "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d"
const TWO_HOURS_MS = 2 * 3_600_000

function poll(): Request {
  const request = new Request("https://console.example.com/internal/v1/gateway/enrollment-revocations", {
    headers: {
      "x-ellmgate-gateway-replica": REPLICA,
      "x-ellmgate-gateway-capabilities": DEVICE_ENFORCEMENT_CAPABILITY,
    },
  })
  bindRequestClientAddress(request, "198.51.100.4")
  return request
}

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
  strings.clear()
  hashes.clear()
})

afterEach(() => {
  clock.restore()
})

describe("gateway feed polls on the console test clock", () => {
  test("a poll recorded after the clock moved is still confirmed when read on the moved clock", async () => {
    clock.setOffset(TWO_HOURS_MS)
    await recordGatewayFeedPoll()
    await recordGatewayPoller(poll())
    expect((await readGatewayFeedStatus()).state).toBe("confirmed")
    const pollers = await readGatewayPollers()
    expect(pollers?.map((poller) => poller.replica)).toEqual([REPLICA])
    expect(allRecentPollersEnforce(pollers ?? [], Date.now() + TWO_HOURS_MS)).toBe(true)
  })

  test("a poll recorded before the clock moved past the confirmation window is stale on the moved clock", async () => {
    await recordGatewayFeedPoll()
    await recordGatewayPoller(poll())
    clock.setOffset(TWO_HOURS_MS)
    expect((await readGatewayFeedStatus()).state).toBe("stale")
    expect(await readGatewayPollers()).toEqual([])
  })
})
