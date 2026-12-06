import { describe, it, expect } from "bun:test"
import { measureComposerSelectMenuScroll } from "./composer-select-menu-scroll"

function mockScrollElement(metrics: { scrollTop: number; scrollHeight: number; clientHeight: number }): HTMLElement {
  return metrics as unknown as HTMLElement
}

describe("measureComposerSelectMenuScroll", () => {
  it("reports non-scrollable when content fits", () => {
    const result = measureComposerSelectMenuScroll(
      mockScrollElement({ scrollTop: 0, scrollHeight: 200, clientHeight: 200 }),
    )
    expect(result.scrollable).toBe(false)
    expect(result.atTop).toBe(true)
    expect(result.atBottom).toBe(true)
  })

  it("reports scrollable with thumb position", () => {
    const result = measureComposerSelectMenuScroll(
      mockScrollElement({ scrollTop: 100, scrollHeight: 400, clientHeight: 200 }),
    )
    expect(result.scrollable).toBe(true)
    expect(result.atTop).toBe(false)
    expect(result.atBottom).toBe(false)
    expect(result.thumbHeightPercent).toBeGreaterThan(0)
    expect(result.thumbTopPercent).toBeGreaterThan(0)
  })

  it("reports bottom when scrolled to end", () => {
    const result = measureComposerSelectMenuScroll(
      mockScrollElement({ scrollTop: 200, scrollHeight: 400, clientHeight: 200 }),
    )
    expect(result.atBottom).toBe(true)
  })
})
