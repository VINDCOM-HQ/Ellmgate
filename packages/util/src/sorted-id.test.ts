import { describe, expect, test } from "bun:test"
import { seekById } from "./sorted-id"

const rows = ["b", "d", "f", "h"].map((id) => ({ id }))

describe("seekById", () => {
  test("finds every present id at its position", () => {
    rows.forEach((row, index) => expect(seekById(rows, row.id)).toEqual({ found: true, index }))
  })

  test("returns the insertion point for an absent id", () => {
    expect(seekById(rows, "a")).toEqual({ found: false, index: 0 })
    expect(seekById(rows, "c")).toEqual({ found: false, index: 1 })
    expect(seekById(rows, "g")).toEqual({ found: false, index: 3 })
    expect(seekById(rows, "z")).toEqual({ found: false, index: 4 })
  })

  test("returns index zero for an empty list", () => {
    expect(seekById([], "x")).toEqual({ found: false, index: 0 })
  })
})
