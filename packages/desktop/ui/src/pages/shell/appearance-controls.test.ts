import { describe, expect, test } from "bun:test"
import { COLOR_SCHEME_ORDER, cycleStep } from "./appearance-controls"

describe("cycleStep", () => {
  test("moves forward and backward with wrap-around", () => {
    expect(cycleStep(["a", "b", "c"], "c", 1)).toBe("a")
    expect(cycleStep(["a", "b", "c"], "a", -1)).toBe("c")
    expect(cycleStep(["a", "b", "c"], "a", 1)).toBe("b")
  })

  test("falls back to the first option for an unknown value", () => {
    expect(cycleStep(["a", "b"], "z", 1)).toBe("a")
  })

  test("returns nothing for an empty list", () => {
    expect(cycleStep([], "a", 1)).toBeUndefined()
  })

  test("cycles colour schemes in system, light, dark order", () => {
    expect(COLOR_SCHEME_ORDER).toEqual(["system", "light", "dark"])
    expect(cycleStep(COLOR_SCHEME_ORDER, "dark", 1)).toBe("system")
  })
})
