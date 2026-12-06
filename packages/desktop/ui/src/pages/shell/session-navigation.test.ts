import { describe, expect, test } from "bun:test"
import { idleWarmup, neighbourWarmup, stepTarget, unseenTarget, wrapIndex } from "./session-navigation"

describe("wrapIndex", () => {
  test("wraps in both directions", () => {
    expect(wrapIndex(-1, 4)).toBe(3)
    expect(wrapIndex(5, 4)).toBe(1)
    expect(wrapIndex(2, 4)).toBe(2)
  })
})

describe("stepTarget", () => {
  test("returns nothing for an empty list", () => {
    expect(stepTarget(0, -1, 1)).toBeUndefined()
  })

  test("starts at either end when no session is active", () => {
    expect(stepTarget(3, -1, 1)).toBe(0)
    expect(stepTarget(3, -1, -1)).toBe(2)
  })

  test("cycles around the list", () => {
    expect(stepTarget(3, 2, 1)).toBe(0)
    expect(stepTarget(3, 0, -1)).toBe(2)
  })
})

describe("unseenTarget", () => {
  const unseen = new Set([1, 4])
  const isUnseen = (index: number) => unseen.has(index)

  test("finds the next unseen session forward and backward", () => {
    expect(unseenTarget(5, 1, 1, isUnseen)).toBe(4)
    expect(unseenTarget(5, 4, 1, isUnseen)).toBe(1)
    expect(unseenTarget(5, 1, -1, isUnseen)).toBe(4)
  })

  test("starts from the edges without an active session", () => {
    expect(unseenTarget(5, -1, 1, isUnseen)).toBe(1)
    expect(unseenTarget(5, -1, -1, isUnseen)).toBe(4)
  })

  test("returns the active session when it is the only unseen one", () => {
    expect(unseenTarget(3, 1, 1, (index) => index === 1)).toBe(1)
  })

  test("returns nothing when no session is unseen", () => {
    expect(unseenTarget(3, 0, 1, () => false)).toBeUndefined()
    expect(unseenTarget(0, -1, 1, () => true)).toBeUndefined()
  })
})

describe("warmup plans", () => {
  test("warms the session ahead urgently when moving forward", () => {
    expect(neighbourWarmup(4, 1, 1)).toEqual([
      { index: 2, priority: "high" },
      { index: 0, priority: "low" },
    ])
  })

  test("warms the session behind urgently when moving backward", () => {
    expect(neighbourWarmup(4, 0, -1)).toEqual([
      { index: 3, priority: "high" },
      { index: 1, priority: "low" },
    ])
  })

  test("warms the first two sessions with nothing active", () => {
    expect(idleWarmup(5, undefined)).toEqual([0, 1])
    expect(idleWarmup(1, undefined)).toEqual([0])
  })

  test("warms the neighbours of the active session", () => {
    expect(idleWarmup(5, 2)).toEqual([3, 1])
    expect(idleWarmup(5, 0)).toEqual([1])
    expect(idleWarmup(5, -1)).toEqual([])
  })
})
