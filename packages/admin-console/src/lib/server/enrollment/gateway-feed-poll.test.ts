import { describe, expect, it } from "bun:test"
import { GATEWAY_FEED_CONFIRMED_SECONDS, gatewayFeedStatus } from "./gateway-feed-poll"

const NOW = Date.parse("2027-01-15T08:00:00.000Z")

describe("gatewayFeedStatus", () => {
  it("is never when no gateway has polled version 2 or the value is not a timestamp", () => {
    expect(gatewayFeedStatus(null, NOW)).toEqual({ state: "never", lastPollAt: null })
    expect(gatewayFeedStatus("yesterday", NOW)).toEqual({ state: "never", lastPollAt: null })
    expect(gatewayFeedStatus("-5", NOW)).toEqual({ state: "never", lastPollAt: null })
  })

  it("is confirmed only within five minutes of the last poll", () => {
    const limit = GATEWAY_FEED_CONFIRMED_SECONDS * 1000
    expect(gatewayFeedStatus(String(NOW - limit), NOW)).toEqual({
      state: "confirmed",
      lastPollAt: new Date(NOW - limit).toISOString(),
    })
    expect(gatewayFeedStatus(String(NOW - limit - 1), NOW).state).toBe("stale")
    expect(gatewayFeedStatus(String(NOW + limit + 1), NOW).state).toBe("stale")
  })
})
