import { describe, expect, it } from "bun:test"
import { LinearTime } from "./linear-time"

function measureSimulatedWork(cost: (size: number) => number) {
  let elapsed = 0
  let scaledRuns = 0
  const measured = LinearTime.measure(
    (scale) => scale,
    (size) => {
      if (size === LinearTime.SCALE) scaledRuns += 1
      elapsed += cost(size)
    },
    {
      now: () => elapsed,
      prepare: () => { elapsed += 1_000 },
    },
  )
  return { measured, scaledRuns }
}

describe("LinearTime", () => {
  it("separates linear growth from quadratic growth", () => {
    expect(LinearTime.SCALE * LinearTime.SCALE).toBeGreaterThan(LinearTime.MAX_GROWTH)
    expect(LinearTime.MAX_GROWTH).toBeGreaterThan(LinearTime.SCALE)
  })

  it("measures linear work below the cutoff and leaves preparation out of the sample", () => {
    const { measured } = measureSimulatedWork((size) => 10 * size)
    expect(measured.baseMs).toBe(10 * measured.repeats)
    expect(measured.scaledMs).toBe(measured.baseMs * LinearTime.SCALE)
    expect(measured.growth).toBe(LinearTime.SCALE)
    expect(measured.growth).toBeLessThan(LinearTime.MAX_GROWTH)
  })

  it("measures quadratic work above the cutoff after retrying", () => {
    const linear = measureSimulatedWork((size) => 10 * size)
    const { measured, scaledRuns } = measureSimulatedWork((size) => 10 * size * size)
    expect(measured.growth).toBe(LinearTime.SCALE * LinearTime.SCALE)
    expect(measured.growth).toBeGreaterThan(LinearTime.MAX_GROWTH)
    expect(measured.repeats).toBe(linear.measured.repeats)
    expect(scaledRuns).toBeGreaterThan(linear.scaledRuns)
  })
})
