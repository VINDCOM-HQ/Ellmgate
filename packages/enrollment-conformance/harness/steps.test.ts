import { describe, expect, it } from "bun:test"
import { Steps, type GatewayVerdict } from "./steps"
import type { Clock } from "./timing"

function fakeClock(start = Date.UTC(2026, 9, 22, 9, 0, 0)): Clock {
  let now = start
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms
    },
  }
}

function verdict(
  clock: Clock,
  code: string | null,
  status = code ? 403 : 200,
  carriedCertificate = true,
): GatewayVerdict {
  return { status, code, carriedCertificate, at: clock.now() }
}

function gatewayRefusingAfter(clock: Clock, refuseAtMs: () => number, code = "device_revoked") {
  const calls: number[] = []
  const probe = async (): Promise<GatewayVerdict> => {
    calls.push(clock.now())
    await clock.sleep(50)
    return clock.now() >= refuseAtMs() ? verdict(clock, code) : verdict(clock, null)
  }
  return { probe, calls }
}

describe("Steps.admitted", () => {
  it("admits any answer that is not a device refusal and carried the certificate when required", () => {
    const clock = fakeClock()
    expect(Steps.admitted(verdict(clock, null, 200))).toBe(true)
    expect(Steps.admitted(verdict(clock, null, 502))).toBe(true)
    expect(Steps.admitted(verdict(clock, null, 404))).toBe(true)
    expect(Steps.admitted(verdict(clock, "device_revoked"))).toBe(false)
    expect(Steps.admitted(verdict(clock, "device_check_unavailable", 503))).toBe(false)
    expect(Steps.admitted(verdict(clock, null, 200, false), { requireCertificate: true })).toBe(false)
    expect(Steps.admitted(verdict(clock, null, 200, false))).toBe(true)
  })

  it("never treats a refusal by the gate before the device check as admitted", () => {
    const clock = fakeClock()
    expect(Steps.admitted(verdict(clock, null, 401))).toBe(false)
    expect(Steps.admitted(verdict(clock, "license_required", 403))).toBe(false)
    expect(Steps.admitted(verdict(clock, "rate_limited", 429))).toBe(false)
    expect(Steps.admitted(verdict(clock, null, 0))).toBe(false)
  })
})

describe("Steps.timeRefusal", () => {
  it("measures from the committed revocation to the first device_revoked", async () => {
    const clock = fakeClock()
    let revokedAt = 0
    const gateway = gatewayRefusingAfter(clock, () => revokedAt + 31_000)
    const timing = await Steps.timeRefusal({
      revoke: async () => {
        await clock.sleep(200)
        revokedAt = clock.now()
      },
      probe: gateway.probe,
      expectCode: "device_revoked",
      clock,
      intervalMs: 1000,
      timeoutMs: 90_000,
    })
    expect(timing.revokedAt).toBe(new Date(revokedAt).toISOString())
    expect(timing.seconds).toBeGreaterThanOrEqual(31)
    expect(timing.seconds).toBeLessThan(32.2)
    expect(timing.attempts).toBe(gateway.calls.length)
    expect(Date.parse(timing.refusedAt) - Date.parse(timing.revokedAt)).toBe(Math.round(timing.seconds * 1000))
  })

  it("ignores other refusals while waiting for the expected code", async () => {
    const clock = fakeClock()
    let n = 0
    const timing = await Steps.timeRefusal({
      revoke: async () => undefined,
      probe: async () => {
        n += 1
        await clock.sleep(10)
        return n < 3 ? verdict(clock, "device_check_unavailable", 503) : verdict(clock, "device_revoked")
      },
      expectCode: "device_revoked",
      clock,
      intervalMs: 1000,
      timeoutMs: 10_000,
    })
    expect(timing.attempts).toBe(3)
  })

  it("fails with the last verdict when the refusal never arrives", async () => {
    const clock = fakeClock()
    const gateway = gatewayRefusingAfter(clock, () => Number.POSITIVE_INFINITY)
    await expect(
      Steps.timeRefusal({
        revoke: async () => undefined,
        probe: gateway.probe,
        expectCode: "device_revoked",
        clock,
        intervalMs: 1000,
        timeoutMs: 5000,
      }),
    ).rejects.toThrow(/did not refuse with device_revoked within 5 s; last answer 200/)
  })
})

describe("Steps.awaitState", () => {
  it("returns the first status that satisfies the predicate", async () => {
    const clock = fakeClock()
    const states = ["active", "active", "blocked"]
    const result = await Steps.awaitState(
      async () => ({ state: states.shift() ?? "blocked" }),
      (s) => s.state === "blocked",
      {
        what: "the engine user key state",
        clock,
        intervalMs: 500,
        timeoutMs: 10_000,
      },
    )
    expect(result.state).toBe("blocked")
  })

  it("names what it waited for when it times out", async () => {
    const clock = fakeClock()
    await expect(
      Steps.awaitState(
        async () => ({ state: "active" }),
        () => false,
        {
          what: "the machine notice",
          clock,
          intervalMs: 500,
          timeoutMs: 2000,
        },
      ),
    ).rejects.toThrow(/the machine notice.*"active"/)
  })
})

describe("Steps.propagationRuns", () => {
  it("runs the requested count with a phase delay before each and summarises", async () => {
    const clock = fakeClock()
    const delays: number[] = []
    const report = await Steps.propagationRuns({
      count: 5,
      clock,
      phaseDelayMs: (index) => {
        delays.push(index)
        return 1000 * index
      },
      runOnce: async (index) => ({
        revokedAt: new Date(clock.now()).toISOString(),
        refusedAt: new Date(clock.now() + (10 + index) * 1000).toISOString(),
        seconds: 10 + index,
        attempts: 10 + index,
      }),
    })
    expect(delays).toEqual([0, 1, 2, 3, 4])
    expect(report.runs.map((run) => run.index)).toEqual([0, 1, 2, 3, 4])
    expect(report.summary.maxSeconds).toBe(14)
    expect(report.summary.p50Seconds).toBe(12)
  })

  it("refuses a zero count", async () => {
    await expect(
      Steps.propagationRuns({
        count: 0,
        clock: fakeClock(),
        phaseDelayMs: () => 0,
        runOnce: async () => {
          throw new Error("unused")
        },
      }),
    ).rejects.toThrow()
  })
})

describe("Steps.phaseDelayMs", () => {
  it("spreads revocations uniformly across one poll interval", () => {
    expect(Steps.phaseDelayMs(() => 0, 30)).toBe(0)
    expect(Steps.phaseDelayMs(() => 0.5, 30)).toBe(15_000)
    expect(Steps.phaseDelayMs(() => 0.999999, 30)).toBeLessThan(30_000)
  })
})

describe("Steps.registrationOutcome", () => {
  it("classifies the console's registration answers", () => {
    expect(Steps.registrationOutcome(200, {})).toBe("registered")
    expect(Steps.registrationOutcome(403, { code: "user_key_blocked" })).toBe("blocked")
    expect(Steps.registrationOutcome(409, { code: "user_key_cap_reached" })).toBe("cap_reached")
    expect(Steps.registrationOutcome(429, { code: "rate_limited" })).toBe("rate_limited")
    expect(Steps.registrationOutcome(403, { v: 2, code: "enrollment_revoked" })).toBe("refused")
    expect(Steps.registrationOutcome(401, null)).toBe("refused")
  })
})

describe("Steps.feedPollIntervals", () => {
  it("returns the seconds between consecutive feed polls", () => {
    const base = Date.UTC(2026, 9, 22, 9, 0, 0)
    expect(Steps.feedPollIntervals([base, base + 29_000, base + 61_500, base + 62_000])).toEqual([29, 32.5, 0.5])
    expect(Steps.feedPollIntervals([base])).toEqual([])
  })

  it("drops sub-second catch-up pages so only poll cycles are summarised", () => {
    const base = Date.UTC(2026, 9, 22, 9, 0, 0)
    expect(Steps.feedPollIntervals([base, base + 29_000, base + 29_300, base + 60_000], { minimumSeconds: 2 })).toEqual(
      [29, 31],
    )
  })
})
