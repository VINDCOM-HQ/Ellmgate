import { describe, expect, it } from "bun:test"
import { runInNewContext } from "node:vm"
import { mergeProjectStore, projectStoreInitScript, SERVER_STORE_KEY } from "./project-store"

const seed = { origins: ["local", "http://engine"], directories: ["/repo/a", "/repo/b"] }

function parse(text: string): Record<string, unknown> {
  return JSON.parse(text)
}

describe("mergeProjectStore", () => {
  it("creates a store listing every directory under every origin", () => {
    const store = parse(mergeProjectStore(null, seed))
    expect(store.list).toEqual([])
    expect(store.lastProject).toEqual({})
    expect(store.projects).toEqual({
      local: [
        { worktree: "/repo/b", expanded: true },
        { worktree: "/repo/a", expanded: true },
      ],
      "http://engine": [
        { worktree: "/repo/b", expanded: true },
        { worktree: "/repo/a", expanded: true },
      ],
    })
  })

  it("keeps existing servers, projects and last project and skips known directories", () => {
    const existing = JSON.stringify({
      list: ["http://other"],
      lastProject: { local: "/repo/a" },
      projects: {
        local: [{ worktree: "/repo/a", expanded: false }, "junk", { name: "no worktree" }],
        "http://other": [{ worktree: "/elsewhere" }],
      },
    })
    const store = parse(mergeProjectStore(existing, seed))
    expect(store.list).toEqual(["http://other"])
    expect(store.lastProject).toEqual({ local: "/repo/a" })
    expect(store.projects).toMatchObject({
      local: [
        { worktree: "/repo/b", expanded: true },
        { worktree: "/repo/a", expanded: false },
      ],
      "http://other": [{ worktree: "/elsewhere" }],
    })
  })

  it("recovers from unreadable or wrongly shaped storage", () => {
    expect(parse(mergeProjectStore("{not json", seed)).list).toEqual([])
    expect(parse(mergeProjectStore("[1,2]", seed)).projects).toBeDefined()
    expect(parse(mergeProjectStore(JSON.stringify({ projects: [], list: {} }), seed)).list).toEqual([])
  })

  it("produces an init script that runs on its own and is idempotent", () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    }
    const script = projectStoreInitScript(seed)
    runInNewContext(script, { localStorage: storage })
    runInNewContext(script, { localStorage: storage })
    const store = parse(values.get(SERVER_STORE_KEY) ?? "{}")
    expect(store.projects).toMatchObject({ local: [{ worktree: "/repo/b" }, { worktree: "/repo/a" }] })
    const local = (store.projects as Record<string, unknown[]>).local
    expect(local).toHaveLength(2)
  })
})
