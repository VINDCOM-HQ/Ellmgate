import { describe, expect, test } from "bun:test"
import {
  INITIAL_TURN_COUNT,
  openingTurnStart,
  stepTarget,
  turnAfter,
  turnsBefore,
  turnsBeforeRevert,
  turnsFrom,
} from "./turn-window"

const turns = ["m1", "m2", "m3", "m4"].map((id) => ({ id }))

describe("turnsBeforeRevert", () => {
  test("keeps everything without a revert point", () => {
    expect(turnsBeforeRevert(turns, undefined)).toEqual(turns)
  })

  test("keeps only turns older than the revert point", () => {
    expect(turnsBeforeRevert(turns, "m3").map((turn) => turn.id)).toEqual(["m1", "m2"])
  })

  test("orders by position in the transcript, not by id", () => {
    const shuffled = [{ id: "mg_z" }, { id: "mg_a" }, { id: "mg_m" }]
    expect(turnsBefore(shuffled, "mg_m").map((turn) => turn.id)).toEqual(["mg_z", "mg_a"])
    expect(turnAfter(shuffled, "mg_z")?.id).toBe("mg_a")
    expect(turnAfter(shuffled, "mg_m")).toBeUndefined()
    expect(turnsBefore(shuffled, "missing")).toHaveLength(3)
  })
})

describe("turnsFrom", () => {
  test("returns the same list for a non-positive start", () => {
    expect(turnsFrom(turns, 0)).toBe(turns)
  })

  test("slices from the start index", () => {
    expect(turnsFrom(turns, 2).map((turn) => turn.id)).toEqual(["m3", "m4"])
  })

  test("is empty past the end", () => {
    expect(turnsFrom(turns, 10)).toEqual([])
  })
})

describe("openingTurnStart", () => {
  test("renders everything for short sessions", () => {
    expect(openingTurnStart(INITIAL_TURN_COUNT)).toBe(0)
  })

  test("renders only the most recent window for long sessions", () => {
    expect(openingTurnStart(INITIAL_TURN_COUNT + 7)).toBe(7)
  })
})

describe("stepTarget", () => {
  test("does nothing without turns", () => {
    expect(stepTarget({ count: 0, currentIndex: -1, offset: 1 })).toEqual({ kind: "none" })
  })

  test("moves forward from the start when nothing is focused", () => {
    expect(stepTarget({ count: 4, currentIndex: -1, offset: 1 })).toEqual({ kind: "index", index: 0 })
  })

  test("lands on latest when moving backward with nothing focused", () => {
    expect(stepTarget({ count: 4, currentIndex: -1, offset: -1 })).toEqual({ kind: "latest" })
  })

  test("reports latest when stepping onto the final turn", () => {
    expect(stepTarget({ count: 4, currentIndex: 2, offset: 1 })).toEqual({ kind: "latest" })
  })

  test("refuses to leave the list", () => {
    expect(stepTarget({ count: 4, currentIndex: 0, offset: -1 })).toEqual({ kind: "none" })
    expect(stepTarget({ count: 4, currentIndex: 3, offset: 1 })).toEqual({ kind: "none" })
  })
})
