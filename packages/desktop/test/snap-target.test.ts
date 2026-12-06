import { describe, expect, it } from "bun:test"
import { hoverOf, physicalBounds, sameBounds } from "../src/snap-target-geometry"

describe("physicalBounds", () => {
  it("keeps CSS pixels at 100% scaling", () => {
    expect(physicalBounds({ left: 1142, top: 0, width: 46, height: 44 }, 1)).toEqual({
      x: 1142,
      y: 0,
      width: 46,
      height: 44,
    })
  })

  it("scales to physical pixels at 150%", () => {
    expect(physicalBounds({ left: 1142, top: 0, width: 46, height: 44 }, 1.5)).toEqual({
      x: 1713,
      y: 0,
      width: 69,
      height: 66,
    })
  })

  it("rounds both edges so neighbouring buttons never overlap or leave a gap", () => {
    const left = physicalBounds({ left: 100.4, top: 0, width: 46, height: 44 }, 1.25)
    const right = physicalBounds({ left: 146.4, top: 0, width: 46, height: 44 }, 1.25)
    expect(left && right && left.x + left.width).toBe(right?.x)
  })

  it("gives no target for an invisible button or a broken scale", () => {
    expect(physicalBounds({ left: 10, top: 0, width: 0, height: 44 }, 1)).toBeNull()
    expect(physicalBounds({ left: 10, top: 0, width: 46, height: 0 }, 1)).toBeNull()
    expect(physicalBounds({ left: 10, top: 0, width: 46, height: 44 }, 0)).toBeNull()
    expect(physicalBounds({ left: 10, top: 0, width: 46, height: 44 }, Number.NaN)).toBeNull()
  })

  it("clamps a button that hangs off the top or left edge", () => {
    expect(physicalBounds({ left: -3, top: -2, width: 46, height: 44 }, 1)).toEqual({
      x: 0,
      y: 0,
      width: 43,
      height: 42,
    })
  })
})

describe("sameBounds", () => {
  it("treats equal rectangles and two missing targets as the same", () => {
    expect(sameBounds({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 4 })).toBe(true)
    expect(sameBounds(null, null)).toBe(true)
  })

  it("sees any change", () => {
    expect(sameBounds({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 5 })).toBe(false)
    expect(sameBounds(null, { x: 1, y: 2, width: 3, height: 4 })).toBe(false)
  })
})

describe("hoverOf", () => {
  it("shows hover while the pointer is over the target and pressed only while held", () => {
    expect(hoverOf("enter")).toEqual({ hovered: true, pressed: false })
    expect(hoverOf("press")).toEqual({ hovered: true, pressed: true })
    expect(hoverOf("release")).toEqual({ hovered: true, pressed: false })
    expect(hoverOf("leave")).toEqual({ hovered: false, pressed: false })
  })
})
