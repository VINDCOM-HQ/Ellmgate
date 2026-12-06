import { describe, expect, it } from "bun:test"
import {
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_EXPANDED_WIDTH,
  clampSidebarDragWidth,
  resolveSidebarCollapsedFromWidth,
} from "./sidebar-width"

describe("clampSidebarDragWidth", () => {
  it("clamps to the collapsed rail width", () => {
    expect(clampSidebarDragWidth(20)).toBe(SIDEBAR_COLLAPSED_WIDTH)
  })

  it("clamps to the expanded width", () => {
    expect(clampSidebarDragWidth(400)).toBe(SIDEBAR_EXPANDED_WIDTH)
  })

  it("passes through values between collapsed and expanded", () => {
    expect(clampSidebarDragWidth(140)).toBe(140)
  })
})

describe("resolveSidebarCollapsedFromWidth", () => {
  it("snaps to collapsed below the midpoint", () => {
    expect(resolveSidebarCollapsedFromWidth(100)).toBe(true)
  })

  it("snaps to expanded at or above the midpoint", () => {
    const midpoint = (SIDEBAR_COLLAPSED_WIDTH + SIDEBAR_EXPANDED_WIDTH) / 2
    expect(resolveSidebarCollapsedFromWidth(midpoint)).toBe(false)
    expect(resolveSidebarCollapsedFromWidth(SIDEBAR_EXPANDED_WIDTH)).toBe(false)
  })

  it("snaps collapsed width to collapsed", () => {
    expect(resolveSidebarCollapsedFromWidth(SIDEBAR_COLLAPSED_WIDTH)).toBe(true)
  })
})
