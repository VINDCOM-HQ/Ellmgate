import { describe, expect, test } from "bun:test"
import {
  normalizeServerUrl,
  projectBucket,
  serverAfterRemoval,
  serverDisplayName,
  withProjectMoved,
  withProjectOpened,
} from "./engine-urls"

describe("server urls", () => {
  test("normalizeServerUrl adds a scheme and trims trailing slashes", () => {
    expect(normalizeServerUrl(" localhost:4096/ ")).toBe("http://localhost:4096")
    expect(normalizeServerUrl("https://a.example//")).toBe("https://a.example")
    expect(normalizeServerUrl("   ")).toBeUndefined()
  })

  test("serverDisplayName strips the scheme", () => {
    expect(serverDisplayName("https://a.example/")).toBe("a.example")
    expect(serverDisplayName("")).toBe("")
  })

  test("projectBucket groups loopback servers", () => {
    expect(projectBucket("http://localhost:4096")).toBe("local")
    expect(projectBucket("http://127.0.0.1:1")).toBe("local")
    expect(projectBucket("http://box:1")).toBe("http://box:1")
    expect(projectBucket("")).toBe("")
  })

  test("serverAfterRemoval keeps the active server or picks the next", () => {
    expect(serverAfterRemoval({ list: ["a", "b"], active: "b", removed: "a" })).toBe("b")
    expect(serverAfterRemoval({ list: ["a", "b"], active: "a", removed: "a" })).toBe("b")
    expect(serverAfterRemoval({ list: ["a"], active: "a", removed: "a", fallback: "d" })).toBe("d")
    expect(serverAfterRemoval({ list: [], active: "a", removed: "a" })).toBe("")
  })
})

describe("stored projects", () => {
  const list = [
    { worktree: "/a", expanded: true },
    { worktree: "/b", expanded: false },
    { worktree: "/c", expanded: true },
  ]

  test("opening prepends new worktrees only", () => {
    expect(withProjectOpened(list, "/a")).toBeUndefined()
    expect(withProjectOpened(list, "/z")?.[0]).toEqual({ worktree: "/z", expanded: true })
  })

  test("moving reorders without mutating", () => {
    expect(withProjectMoved(list, "/a", 2)?.map((x) => x.worktree)).toEqual(["/b", "/c", "/a"])
    expect(withProjectMoved(list, "/c", 0)?.map((x) => x.worktree)).toEqual(["/c", "/a", "/b"])
    expect(withProjectMoved(list, "/a", 0)).toBeUndefined()
    expect(withProjectMoved(list, "/q", 1)).toBeUndefined()
    expect(list.map((x) => x.worktree)).toEqual(["/a", "/b", "/c"])
  })
})
