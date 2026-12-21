import { describe, expect, test } from "bun:test"
import { contrastRatio, over, parseColour } from "./contrast"

describe("parseColour", () => {
  test("reads rgb, rgba and srgb colour functions", () => {
    expect(parseColour("rgb(7, 17, 31)")).toEqual({ r: 7, g: 17, b: 31, a: 1 })
    expect(parseColour("rgba(255, 255, 255, 0.5)")).toEqual({ r: 255, g: 255, b: 255, a: 0.5 })
    expect(parseColour("color(srgb 1 0.5 0 / 0.25)")).toEqual({ r: 255, g: 127.5, b: 0, a: 0.25 })
    expect(parseColour("transparent")).toEqual({ r: 0, g: 0, b: 0, a: 0 })
  })

  test("returns nothing for values it cannot read", () => {
    expect(parseColour("var(--x)")).toBeUndefined()
    expect(parseColour("oklch(0.5 0.1 120)")).toBeUndefined()
  })
})

describe("contrastRatio", () => {
  test("gives 21 for black on white and 1 for a colour on itself", () => {
    const black = { r: 0, g: 0, b: 0, a: 1 }
    const white = { r: 255, g: 255, b: 255, a: 1 }
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5)
    expect(contrastRatio(white, white)).toBeCloseTo(1, 5)
  })

  test("composites a translucent colour over its backdrop", () => {
    const half = over({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 })
    expect(half.a).toBe(1)
    expect(half.r).toBeCloseTo(127.5, 5)
  })
})
