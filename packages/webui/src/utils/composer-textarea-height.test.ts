import { describe, expect, it } from "bun:test"
import {
  COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
  clampComposerTextareaHeight,
  resolveComposerResizeHeight,
  resolveComposerTextareaHeight,
} from "./composer-textarea-height"

describe("clampComposerTextareaHeight", () => {
  it("clamps below minimum", () => {
    expect(clampComposerTextareaHeight(20, 400)).toBe(COMPOSER_TEXTAREA_MIN_HEIGHT_PX)
  })

  it("clamps above maximum", () => {
    expect(clampComposerTextareaHeight(500, 400)).toBe(400)
  })

  it("returns value within range", () => {
    expect(clampComposerTextareaHeight(180, 400)).toBe(180)
  })
})

describe("resolveComposerTextareaHeight", () => {
  it("uses content height when larger than minimum", () => {
    expect(resolveComposerTextareaHeight(120, 64, 400)).toBe(120)
  })

  it("uses minimum when content is shorter", () => {
    expect(resolveComposerTextareaHeight(40, 180, 400)).toBe(180)
  })

  it("caps at maximum", () => {
    expect(resolveComposerTextareaHeight(500, 64, 400)).toBe(400)
  })
})

describe("resolveComposerResizeHeight", () => {
  it("grows when dragging upward", () => {
    expect(resolveComposerResizeHeight(120, 300, 260, 400)).toBe(160)
  })

  it("shrinks when dragging downward", () => {
    expect(resolveComposerResizeHeight(160, 300, 340, 400)).toBe(120)
  })

  it("does not shrink below minimum", () => {
    expect(resolveComposerResizeHeight(80, 300, 400, 400)).toBe(COMPOSER_TEXTAREA_MIN_HEIGHT_PX)
  })
})
