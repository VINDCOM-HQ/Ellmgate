import { describe, expect, test } from "bun:test"
import type { EventFrame } from "@ellmgate-ai/sdk"
import { invalidateFromWatcher } from "./watcher"

const changed = (path: string, change: "added" | "changed" | "removed"): EventFrame => ({
  event: "workspace.file.changed",
  workspace: "/repo",
  data: { path, change },
})

describe("file watcher invalidation", () => {
  test("reloads open files and refreshes loaded parent on add", () => {
    const loads: string[] = []
    const refresh: string[] = []
    invalidateFromWatcher(changed("src/new.ts", "added"), {
      normalize: (input) => input,
      hasFile: (path) => path === "src/new.ts",
      loadFile: (path) => loads.push(path),
      node: () => undefined,
      isDirLoaded: (path) => path === "src",
      refreshDir: (path) => refresh.push(path),
    })

    expect(loads).toEqual(["src/new.ts"])
    expect(refresh).toEqual(["src"])
  })

  test("refreshes only changed loaded directory nodes", () => {
    const refresh: string[] = []

    invalidateFromWatcher(changed("src", "changed"), {
      normalize: (input) => input,
      hasFile: () => false,
      loadFile: () => {},
      node: () => ({ path: "src", type: "directory", name: "src", absolutePath: "/repo/src", ignored: false }),
      isDirLoaded: (path) => path === "src",
      refreshDir: (path) => refresh.push(path),
    })

    invalidateFromWatcher(changed("src/file.ts", "changed"), {
      normalize: (input) => input,
      hasFile: () => false,
      loadFile: () => {},
      node: () => ({
        path: "src/file.ts",
        type: "file",
        name: "file.ts",
        absolutePath: "/repo/src/file.ts",
        ignored: false,
      }),
      isDirLoaded: () => true,
      refreshDir: (path) => refresh.push(path),
    })

    expect(refresh).toEqual(["src"])
  })

  test("ignores invalid or git watcher updates", () => {
    const refresh: string[] = []

    invalidateFromWatcher(changed(".git/index.lock", "changed"), {
      normalize: (input) => input,
      hasFile: () => true,
      loadFile: () => {
        throw new Error("should not load")
      },
      node: () => undefined,
      isDirLoaded: () => true,
      refreshDir: (path) => refresh.push(path),
    })

    invalidateFromWatcher(
      { event: "session.turn.finished", workspace: "/repo", data: { sessionId: "sn" } },
      {
        normalize: (input) => input,
        hasFile: () => false,
        loadFile: () => {},
        node: () => undefined,
        isDirLoaded: () => true,
        refreshDir: (path) => refresh.push(path),
      },
    )

    expect(refresh).toEqual([])
  })
})
