import { describe, expect, test } from "bun:test"
import { draggedSize } from "./splitter"

describe("draggedSize", () => {
  test("a horizontal handle on the end edge grows when dragged right", () => {
    expect(draggedSize({ direction: "horizontal", edge: "end" }, 100, 130, 200)).toBe(230)
  })

  test("a horizontal handle on the start edge grows when dragged left", () => {
    expect(draggedSize({ direction: "horizontal", edge: "start" }, 100, 70, 200)).toBe(230)
  })

  test("a vertical handle on the start edge grows when dragged up", () => {
    expect(draggedSize({ direction: "vertical", edge: "start" }, 300, 260, 120)).toBe(160)
  })

  test("a vertical handle on the end edge grows when dragged down", () => {
    expect(draggedSize({ direction: "vertical", edge: "end" }, 300, 340, 120)).toBe(160)
  })
})
