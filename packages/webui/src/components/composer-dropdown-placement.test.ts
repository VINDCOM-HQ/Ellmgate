import { describe, expect, it } from "bun:test"
import { resolveComposerDropdownLeftPx, resolveComposerDropdownVerticalPlacement } from "./composer-dropdown-placement"

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

describe("resolveComposerDropdownVerticalPlacement", () => {
  const viewport = { width: 1280, height: 800 }

  it("opens below when there is room under the anchor", () => {
    const anchor = rect(100, 200, 120, 36)
    expect(resolveComposerDropdownVerticalPlacement(anchor, 200, viewport)).toBe("below")
  })

  it("opens above when below is tight and above has more room", () => {
    const anchor = rect(100, 700, 120, 36)
    expect(resolveComposerDropdownVerticalPlacement(anchor, 200, viewport)).toBe("above")
  })
})

describe("resolveComposerDropdownLeftPx", () => {
  const viewport = { width: 1280, height: 800 }

  it("aligns menu to pill left edge within root", () => {
    const root = rect(500, 600, 80, 36)
    const pill = rect(420, 600, 140, 36)
    expect(resolveComposerDropdownLeftPx(root, pill, 220, viewport)).toBe(-80)
  })

  it("shifts left when menu would overflow the viewport right edge", () => {
    const root = rect(900, 600, 80, 36)
    const pill = rect(900, 600, 140, 36)
    const panelWidth = 280
    const left = resolveComposerDropdownLeftPx(root, pill, panelWidth, viewport)
    expect(root.left + left + panelWidth).toBeLessThanOrEqual(viewport.width - 16)
  })
})
