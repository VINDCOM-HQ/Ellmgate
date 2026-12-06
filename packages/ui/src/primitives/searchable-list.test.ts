import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createSearchableList, type SearchableListOptions } from "./searchable-list"

type Row = { id: string; group: string }

const ROWS: Row[] = [
  { id: "beta", group: "b" },
  { id: "alpha", group: "a" },
  { id: "bravo", group: "b" },
]

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function withList(extra: Partial<SearchableListOptions<Row>> = {}) {
  return createRoot((dispose) => ({
    list: createSearchableList<Row>({ items: ROWS, keyOf: (row) => row.id, matchOn: ["id"], ...extra }),
    dispose,
  }))
}

describe("createSearchableList", () => {
  test("groups entries by heading in first-seen order", async () => {
    const { list, dispose } = withList({ groupOf: (row) => row.group })
    await settle()
    expect(list.sections.latest.map((section) => section.heading)).toEqual(["b", "a"])
    expect(list.entries().map((row) => row.id)).toEqual(["beta", "bravo", "alpha"])
    dispose()
  })

  test("highlights the first entry unless told to start blank", async () => {
    const first = withList()
    const blank = withList({ startBlank: true })
    await settle()
    expect(first.list.highlighted()).toBe("beta")
    expect(blank.list.highlighted()).toBe("")
    first.dispose()
    blank.dispose()
  })

  test("narrows entries to the query and clears back to everything", async () => {
    const { list, dispose } = withList()
    list.setQuery("alp")
    await settle()
    expect(list.entries().map((row) => row.id)).toEqual(["alpha"])
    list.clearQuery()
    await settle()
    expect(list.entries()).toHaveLength(3)
    dispose()
  })

  test("loads items from a function of the query", async () => {
    const asked: string[] = []
    const { list, dispose } = withList({
      items: (query) => {
        asked.push(query)
        return Promise.resolve(ROWS.slice(0, 1))
      },
    })
    await settle()
    expect(list.entries().map((row) => row.id)).toEqual(["beta"])
    expect(asked).toContain("")
    dispose()
  })
})
