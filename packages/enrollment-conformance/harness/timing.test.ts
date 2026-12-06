import { describe, expect, it } from "bun:test"
import { Timing, type Clock } from "./timing"

function fakeClock(start = 1_000_000): Clock & { readonly slept: number[] } {
  let now = start
  const slept: number[] = []
  return {
    slept,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms)
      now += ms
    },
  }
}

describe("Timing.percentile", () => {
  it("uses the nearest rank on the sorted samples", () => {
    const samples = [9, 1, 5, 3, 7]
    expect(Timing.percentile(samples, 0.5)).toBe(5)
    expect(Timing.percentile(samples, 0.95)).toBe(9)
    expect(Timing.percentile(samples, 0.2)).toBe(1)
    expect(Timing.percentile([4], 0.95)).toBe(4)
  })

  it("matches the nightly sample size rank", () => {
    const samples = Array.from({ length: 30 }, (_, index) => index + 1)
    expect(Timing.percentile(samples, 0.5)).toBe(15)
    expect(Timing.percentile(samples, 0.95)).toBe(29)
  })

  it("refuses an empty sample or an out-of-range fraction", () => {
    expect(() => Timing.percentile([], 0.5)).toThrow()
    expect(() => Timing.percentile([1], 0)).toThrow()
    expect(() => Timing.percentile([1], 1.5)).toThrow()
  })

  it("never reorders the caller's samples", () => {
    const samples = [3, 1, 2]
    Timing.percentile(samples, 0.5)
    expect(samples).toEqual([3, 1, 2])
  })
})

describe("Timing.summarise", () => {
  it("reports count, min, p50, p95, max and mean rounded to milliseconds", () => {
    expect(Timing.summarise([12.0004, 31.5, 20.25, 8, 35])).toEqual({
      count: 5,
      minSeconds: 8,
      p50Seconds: 20.25,
      p95Seconds: 35,
      maxSeconds: 35,
      meanSeconds: 21.35,
    })
  })

  it("refuses negative, infinite or missing samples", () => {
    expect(() => Timing.summarise([])).toThrow()
    expect(() => Timing.summarise([1, -1])).toThrow()
    expect(() => Timing.summarise([Number.POSITIVE_INFINITY])).toThrow()
    expect(() => Timing.summarise([Number.NaN])).toThrow()
  })

  it("holds the bound exactly at 60 seconds and fails above it", () => {
    expect(Timing.withinBound(Timing.summarise([10, 60]))).toBe(true)
    expect(Timing.withinBound(Timing.summarise([10, 60.001]))).toBe(false)
  })
})

describe("gateway feed timing model", () => {
  it("mirrors the consumer retry back-off of 15 s doubling to 120 s", () => {
    expect([1, 2, 3, 4, 5, 9, 40].map(Timing.retryDelaySeconds)).toEqual([15, 30, 60, 120, 120, 120, 120])
    expect(() => Timing.retryDelaySeconds(0)).toThrow()
    expect(() => Timing.retryDelaySeconds(1.5)).toThrow()
  })

  it("applies plus or minus 20 % jitter", () => {
    expect(Timing.jitterBounds(30)).toEqual({ minSeconds: 24, maxSeconds: 36 })
    expect(Timing.jitterBounds(15)).toEqual({ minSeconds: 12, maxSeconds: 18 })
  })

  it("puts the healthy worst case inside the 60 s bound", () => {
    expect(Timing.worstCaseHealthySeconds()).toBe(36)
    expect(Timing.worstCaseHealthySeconds()).toBeLessThanOrEqual(Timing.MAX_PROPAGATION_SECONDS)
  })

  it("shows one failed poll can still fit and two cannot be promised", () => {
    expect(Timing.worstCaseWithFailedPolls(0)).toBe(36)
    expect(Timing.worstCaseWithFailedPolls(1)).toBe(54)
    expect(Timing.worstCaseWithFailedPolls(2)).toBe(90)
    expect(Timing.worstCaseWithFailedPolls(2)).toBeGreaterThan(Timing.MAX_PROPAGATION_SECONDS)
    expect(() => Timing.worstCaseWithFailedPolls(-1)).toThrow()
  })
})

describe("Timing.runsFor", () => {
  it("runs 5 on pull requests and 30 nightly", () => {
    expect(Timing.runsFor(undefined, undefined)).toBe(5)
    expect(Timing.runsFor("pull_request", undefined)).toBe(5)
    expect(Timing.runsFor("nightly", undefined)).toBe(30)
    expect(Timing.runsFor("nightly", "")).toBe(30)
  })

  it("accepts an explicit count and refuses nonsense", () => {
    expect(Timing.runsFor("nightly", "7")).toBe(7)
    expect(() => Timing.runsFor(undefined, "0")).toThrow()
    expect(() => Timing.runsFor(undefined, "2.5")).toThrow()
    expect(() => Timing.runsFor(undefined, "lots")).toThrow()
    expect(() => Timing.runsFor(undefined, "101")).toThrow()
  })
})

describe("Timing.pollUntil", () => {
  it("returns the first accepted value with the elapsed time and attempts", async () => {
    const clock = fakeClock()
    const values = [1, 2, 3, 4]
    const outcome = await Timing.pollUntil(
      async () => values.shift() ?? 0,
      (value) => value === 3,
      { intervalMs: 1000, timeoutMs: 10_000, clock },
    )
    expect(outcome).toEqual({ kind: "accepted", value: 3, elapsedMs: 2000, attempts: 3 })
    expect(clock.slept).toEqual([1000, 1000])
  })

  it("times out with the last value without sleeping past the deadline", async () => {
    const clock = fakeClock()
    const outcome = await Timing.pollUntil(
      async () => "no",
      () => false,
      {
        intervalMs: 1000,
        timeoutMs: 3500,
        clock,
      },
    )
    expect(outcome).toEqual({ kind: "timeout", last: "no", elapsedMs: 3000, attempts: 4 })
  })

  it("counts the probe's own duration", async () => {
    const clock = fakeClock()
    const outcome = await Timing.pollUntil(
      async () => {
        await clock.sleep(400)
        return clock.now()
      },
      () => true,
      { intervalMs: 1000, timeoutMs: 5000, clock },
    )
    expect(outcome.kind).toBe("accepted")
    expect(outcome.elapsedMs).toBe(400)
  })
})
