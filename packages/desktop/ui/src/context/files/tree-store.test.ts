import { describe, expect, test } from "bun:test"
import type { WorkspaceEntry } from "@ellmgate-ai/sdk"
import { createRoot } from "solid-js"
import { createFileTreeStore, prunedNodePaths } from "./tree-store"

const node = (path: string, type: "file" | "directory" = "file") =>
  ({ path, type, name: path }) as unknown as WorkspaceEntry

describe("prunedNodePaths", () => {
  test("removes vanished children and everything under vanished directories", () => {
    const nodes = {
      "src/a.ts": node("src/a.ts"),
      "src/lib": node("src/lib", "directory"),
      "src/lib/x.ts": node("src/lib/x.ts"),
      "src/libx.ts": node("src/libx.ts"),
    }
    const doomed = prunedNodePaths({ previous: ["src/a.ts", "src/lib"], next: new Set(["src/a.ts"]), nodes })
    expect(doomed.sort()).toEqual(["src/lib", "src/lib/x.ts"])
  })
})

describe("createFileTreeStore", () => {
  const harness = (list: (dir: string) => Promise<WorkspaceEntry[]>) =>
    createRoot(() => {
      const errors: string[] = []
      const store = createFileTreeStore({
        scope: () => "/repo",
        normalizeDir: (input) => input.replace(/\/+$/, ""),
        list,
        onError: (message) => errors.push(message),
      })
      return { store, errors }
    })

  test("lists a directory once and exposes children", async () => {
    const calls: string[] = []
    const { store } = harness(async (dir) => {
      calls.push(dir)
      return [node("src/a.ts")]
    })
    await store.listDir("src/")
    await store.listDir("src")
    expect(calls).toEqual(["src"])
    expect(store.children("src").map((x) => x.path)).toEqual(["src/a.ts"])
    expect(store.isLoaded("src")).toBe(true)
    await store.listDir("src", { force: true })
    expect(calls).toEqual(["src", "src"])
  })

  test("records failures and reports them", async () => {
    const { store, errors } = harness(async () => {
      throw new Error("denied")
    })
    await store.listDir("x")
    expect(store.dirState("x")).toMatchObject({ loading: false, error: "denied" })
    expect(errors).toEqual(["denied"])
  })

  test("toggles expansion and resets to the root", () => {
    const { store } = harness(async () => [])
    store.collapseDir("a")
    expect(store.dirState("a")?.expanded).toBe(false)
    store.reset()
    expect(store.dirState("a")).toBeUndefined()
    expect(store.dirState("")?.expanded).toBe(true)
  })
})
