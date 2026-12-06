import { describe, expect, test } from "bun:test"
import { insertSortedCopy, locateById, removeSorted, upsertSorted, type SortedSlot } from "./sorted-slot"
import { byOrder, newestFirst } from "./utils"

type Row = { id: string; order: number; value?: number }

function arraySlot(initial?: Row[]) {
  const box: { list: Row[] | undefined } = { list: initial }
  const slot: SortedSlot<Row> = {
    read: () => box.list,
    seed: (item) => {
      box.list = [item]
    },
    replace: (index, item) => {
      box.list = (box.list ?? []).map((row, i) => (i === index ? item : row))
    },
    edit: (change) => {
      const draft = [...(box.list ?? [])]
      change(draft)
      box.list = draft
    },
    compare: byOrder,
  }
  return { box, slot }
}

describe("sorted-slot", () => {
  test("seeds an empty slot", () => {
    const { box, slot } = arraySlot()
    upsertSorted(slot, { id: "b", order: 1 })
    expect(box.list).toEqual([{ id: "b", order: 1 }])
  })

  test("inserts by order, not by id, and replaces existing rows", () => {
    const { box, slot } = arraySlot([
      { id: "z", order: 0 },
      { id: "a", order: 2 },
    ])
    upsertSorted(slot, { id: "m", order: 1 })
    upsertSorted(slot, { id: "a", order: 2, value: 2 })
    expect(box.list).toEqual([
      { id: "z", order: 0 },
      { id: "m", order: 1 },
      { id: "a", order: 2, value: 2 },
    ])
  })

  test("moves a row whose order changed", () => {
    const { box, slot } = arraySlot([
      { id: "a", order: 0 },
      { id: "b", order: 1 },
    ])
    upsertSorted(slot, { id: "a", order: 5 })
    expect(box.list?.map((row) => row.id)).toEqual(["b", "a"])
  })

  test("removes only rows that exist", () => {
    const { box, slot } = arraySlot([
      { id: "a", order: 0 },
      { id: "b", order: 1 },
    ])
    expect(removeSorted(slot, "z")).toBe(false)
    expect(removeSorted(slot, "a")).toBe(true)
    expect(box.list).toEqual([{ id: "b", order: 1 }])
  })

  test("locates and copies without mutating", () => {
    const list = [
      { id: "a", createdAt: "1970-01-01T00:00:00.003Z" },
      { id: "c", createdAt: "1970-01-01T00:00:00.001Z" },
    ]
    expect(locateById(list, "c")).toEqual({ found: true, index: 1 })
    expect(locateById(list, "x").found).toBe(false)
    const copied = insertSortedCopy(list, { id: "b", createdAt: "1970-01-01T00:00:00.002Z" }, newestFirst)
    expect(copied.map((x) => x.id)).toEqual(["a", "b", "c"])
    expect(list.map((x) => x.id)).toEqual(["a", "c"])
  })
})
