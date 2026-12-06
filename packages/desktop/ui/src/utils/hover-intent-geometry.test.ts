import { describe, expect, test } from "bun:test"
import { appendToTrail, containsPoint, decideHoverDelay, steersIntoSubmenu } from "./hover-intent-geometry"

const bounds = { left: 0, right: 100, top: 0, bottom: 200 }
const tuning = { delay: 250, tolerance: 80, edge: 18 }

describe("containsPoint", () => {
  test("includes edges and excludes outside points", () => {
    expect(containsPoint(bounds, { x: 0, y: 200 })).toBe(true)
    expect(containsPoint(bounds, { x: 101, y: 10 })).toBe(false)
  })
})

describe("steersIntoSubmenu", () => {
  test("moving right toward the menu edge narrows both corner gradients", () => {
    expect(steersIntoSubmenu({ x: 10, y: 100 }, { x: 40, y: 100 }, bounds, 80)).toBe(true)
  })

  test("moving straight down does not count as aiming", () => {
    expect(steersIntoSubmenu({ x: 40, y: 50 }, { x: 40, y: 150 }, bounds, 80)).toBe(false)
  })
})

describe("decideHoverDelay", () => {
  test("needs at least two samples", () => {
    expect(decideHoverDelay([{ x: 1, y: 1 }], bounds, undefined, tuning)).toEqual({ delay: 0, paused: undefined })
  })

  test("delays when the pointer hugs the right edge", () => {
    const trail = [
      { x: 50, y: 10 },
      { x: 90, y: 300 },
    ]
    expect(decideHoverDelay(trail, bounds, undefined, tuning)).toEqual({ delay: 250, paused: { x: 90, y: 300 } })
  })

  test("does not delay twice for the same resting point", () => {
    const latest = { x: 40, y: 100 }
    const trail = [{ x: 10, y: 100 }, latest]
    expect(decideHoverDelay(trail, bounds, latest, tuning)).toEqual({ delay: 0, paused: latest })
  })

  test("ignores trails that started outside the menu", () => {
    const trail = [
      { x: 150, y: 100 },
      { x: 40, y: 100 },
    ]
    expect(decideHoverDelay(trail, bounds, undefined, tuning).delay).toBe(0)
  })

  test("clears the pause when the pointer wanders away", () => {
    const trail = [
      { x: 40, y: 50 },
      { x: 40, y: 150 },
    ]
    expect(decideHoverDelay(trail, bounds, { x: 1, y: 1 }, tuning)).toEqual({ delay: 0, paused: undefined })
  })
})

describe("appendToTrail", () => {
  test("keeps only the newest samples without mutating the input", () => {
    const start = [
      { x: 1, y: 1 },
      { x: 2, y: 2 },
    ]
    const next = appendToTrail(start, { x: 3, y: 3 }, 2)
    expect(next).toEqual([
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ])
    expect(start).toHaveLength(2)
  })
})
