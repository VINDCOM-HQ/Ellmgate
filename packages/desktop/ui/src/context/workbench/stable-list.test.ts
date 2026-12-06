import { describe, expect, test } from "bun:test"
import { createEffect, createRoot, createSignal, on } from "solid-js"
import { createStableList } from "./stable-list"

type Row = { worktree: string; name: string; icon: { color?: string } }

const row = (worktree: string, name: string, color?: string): Row => ({ worktree, name, icon: { color } })

function harness(initial: Row[]) {
  return createRoot(() => {
    const [rows, setRows] = createSignal(initial)
    return { list: createStableList(rows, "worktree"), setRows }
  })
}

describe("createStableList", () => {
  test("keeps the same objects when the source rebuilds equal rows", () => {
    const { list, setRows } = harness([row("/a", "A"), row("/b", "B")])
    const [firstA, firstB] = list()
    setRows([row("/a", "A"), row("/b", "B")])
    expect(list()[0]).toBe(firstA)
    expect(list()[1]).toBe(firstB)
  })

  test("updates changed fields in place without replacing the row", () => {
    const { list, setRows } = harness([row("/a", "A")])
    const first = list()[0]
    setRows([row("/a", "Renamed", "violet")])
    expect(list()[0]).toBe(first)
    expect(list()[0].name).toBe("Renamed")
    expect(list()[0].icon.color).toBe("violet")
  })

  test("follows reorders, additions and removals by key", () => {
    const { list, setRows } = harness([row("/a", "A"), row("/b", "B")])
    const [firstA, firstB] = list()
    setRows([row("/b", "B"), row("/c", "C")])
    expect(list().map((entry) => entry.worktree)).toEqual(["/b", "/c"])
    expect(list()[0]).toBe(firstB)
    expect(list().includes(firstA)).toBe(false)
  })

  test("hands out a new list when the contents change so reference-only readers re-run", async () => {
    const { list, setRows, runs } = createRoot(() => {
      const [rows, setRows] = createSignal<Row[]>([])
      const list = createStableList(rows, "worktree")
      const [runs, setRuns] = createSignal(0)
      createEffect(on(list, () => setRuns((count) => count + 1)))
      return { list, setRows, runs }
    })
    await Promise.resolve()
    const before = runs()
    setRows([row("/a", "A")])
    await Promise.resolve()
    expect(runs()).toBe(before + 1)
    expect(list()).toHaveLength(1)
  })
})
