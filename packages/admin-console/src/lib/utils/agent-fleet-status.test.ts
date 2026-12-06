import { describe, it, expect } from "bun:test"
import { agentHeartbeatStatus, fleetSegmentPercent, summarizeAgentFleet } from "./agent-fleet-status"

describe("agent-fleet-status", () => {
  const now = Date.parse("2026-06-16T12:00:00.000Z")

  it("classifies heartbeat recency into online, stale, and offline", () => {
    expect(agentHeartbeatStatus(null, now)).toBe("offline")
    expect(agentHeartbeatStatus(new Date(now - 30_000).toISOString(), now)).toBe("online")
    expect(agentHeartbeatStatus(new Date(now - 5 * 60_000).toISOString(), now)).toBe("stale")
    expect(agentHeartbeatStatus(new Date(now - 15 * 60_000).toISOString(), now)).toBe("offline")
    expect(agentHeartbeatStatus(new Date(now - 2 * 60_000).toISOString(), now)).toBe("stale")
    expect(agentHeartbeatStatus(new Date(now - 10 * 60_000).toISOString(), now)).toBe("offline")
  })

  it("summarizes fleet counts and utilization", () => {
    const summary = summarizeAgentFleet(
      [
        { lastHeartbeatAt: new Date(now - 30_000).toISOString() },
        { lastHeartbeatAt: new Date(now - 30_000).toISOString() },
        { lastHeartbeatAt: new Date(now - 5 * 60_000).toISOString() },
        { lastHeartbeatAt: null },
      ],
      now,
    )

    expect(summary).toEqual({
      total: 4,
      online: 2,
      stale: 1,
      offline: 1,
      utilizationPercent: 50,
    })
  })

  it("computes segment width percentages for stacked bars", () => {
    expect(fleetSegmentPercent(2, 4)).toBe(50)
    expect(fleetSegmentPercent(0, 4)).toBe(0)
    expect(fleetSegmentPercent(1, 0)).toBe(0)
  })
})
