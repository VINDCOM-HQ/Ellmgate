import { describe, expect, test } from "bun:test"
import { createSessionSearch } from "./session-search"

function setup(listing: Record<string, Array<{ id: string; title: string }>>, fail: readonly string[] = []) {
  const calls: string[] = []
  const search = createSessionSearch({
    directories: () => Object.keys(listing),
    describe: (directory) => `in ${directory}`,
    list: async (directory) => {
      calls.push(directory)
      if (fail.includes(directory)) throw new Error("boom")
      return listing[directory] ?? []
    },
  })
  return { search, calls }
}

describe("createSessionSearch", () => {
  test("returns nothing for a blank query", () => {
    const { search, calls } = setup({ "/a": [{ id: "1", title: "One" }] })
    expect(search("  ")).toEqual([])
    expect(calls).toEqual([])
  })

  test("merges every workspace, labels each hit and drops duplicates", async () => {
    const { search } = setup({
      "/a": [
        { id: "1", title: "One" },
        { id: "1", title: "One again" },
      ],
      "/b": [{ id: "2", title: "Two" }],
    })
    expect(await search("o")).toEqual([
      { id: "1", title: "One", description: "in /a", directory: "/a" },
      { id: "2", title: "Two", description: "in /b", directory: "/b" },
    ])
  })

  test("caches results until the query is cleared", async () => {
    const { search, calls } = setup({ "/a": [{ id: "1", title: "One" }] })
    await search("o")
    expect(search("on")).toEqual([{ id: "1", title: "One", description: "in /a", directory: "/a" }])
    expect(calls).toEqual(["/a"])
    search("")
    await search("o")
    expect(calls).toEqual(["/a", "/a"])
  })

  test("shares an in-flight request", async () => {
    const { search, calls } = setup({ "/a": [{ id: "1", title: "One" }] })
    const first = search("o")
    const second = search("on")
    expect(second).toBe(first)
    await first
    expect(calls).toEqual(["/a"])
  })

  test("discards results that arrive after the query was cleared", async () => {
    const { search } = setup({ "/a": [{ id: "1", title: "One" }] })
    const pending = search("o")
    search("")
    expect(await pending).toEqual([])
  })

  test("treats a failing workspace as empty", async () => {
    const { search } = setup({ "/a": [{ id: "1", title: "One" }], "/b": [] }, ["/b"])
    expect(await search("o")).toHaveLength(1)
  })
})
