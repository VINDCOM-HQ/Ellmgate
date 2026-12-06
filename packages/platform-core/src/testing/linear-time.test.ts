import { describe, expect, it } from "bun:test"
import { LinearTime } from "./linear-time"

function values(size: number): Uint32Array {
  return Uint32Array.from({ length: size }, (_, index) => (index * 2_654_435_761) >>> 0)
}

function linearChecksum(input: Uint32Array): number {
  return input.reduce((sum, value) => (sum + value) >>> 0, 0)
}

function quadraticChecksum(input: Uint32Array): number {
  return input.reduce((outer, left) => input.reduce((inner, right) => (inner + (left ^ right)) >>> 0, outer), 0)
}

describe("LinearTime", () => {
  it("separates linear growth from quadratic growth", () => {
    expect(LinearTime.SCALE * LinearTime.SCALE).toBeGreaterThan(LinearTime.MAX_GROWTH)
    expect(LinearTime.MAX_GROWTH).toBeGreaterThan(LinearTime.SCALE)
  })

  it(
    "passes a linear workload",
    () => {
      const measured = LinearTime.measure((scale) => values(500_000 * scale), linearChecksum)
      expect(measured.baseMs).toBeGreaterThan(0)
      expect(measured.growth).toBeLessThan(LinearTime.MAX_GROWTH)
    },
    LinearTime.TEST_TIMEOUT_MS,
  )

  it(
    "catches a quadratic workload",
    () => {
      const measured = LinearTime.measure((scale) => values(1_000 * scale), quadraticChecksum)
      expect(measured.growth).toBeGreaterThan(LinearTime.MAX_GROWTH)
    },
    LinearTime.TEST_TIMEOUT_MS,
  )
})
