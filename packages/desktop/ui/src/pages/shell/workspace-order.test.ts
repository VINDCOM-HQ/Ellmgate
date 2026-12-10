import { describe, expect, test } from "bun:test"
import {
  arrangeWorkspaces,
  ownerOf,
  pickStartupProject,
  startupDestination,
  newChatDirectory,
  expandedWorkspaceDirs,
  moveWorkspace,
  orderWithCreated,
  sameOrder,
  strayWorkspace,
} from "./workspace-order"

const never = () => false

describe("strayWorkspace", () => {
  test("only reports a current directory outside the project", () => {
    expect(strayWorkspace(["/r", "/r-a"], "/r", "/r-b")).toBe("/r-b")
    expect(strayWorkspace(["/r", "/r-a"], "/r", "/r-a")).toBeUndefined()
    expect(strayWorkspace(["/r"], "/r", "/r")).toBeUndefined()
    expect(strayWorkspace(["/r"], "/r")).toBeUndefined()
  })
})

describe("arrangeWorkspaces", () => {
  test("uses project order when nothing is saved", () => {
    expect(arrangeWorkspaces({ local: "/r", sandboxes: ["/a"], pending: never })).toEqual(["/r", "/a"])
    expect(arrangeWorkspaces({ local: "/r", sandboxes: ["/a"], current: "/x", pending: never })).toEqual([
      "/r",
      "/a",
      "/x",
    ])
  })

  test("respects the saved order and appends a settled stray", () => {
    expect(
      arrangeWorkspaces({
        local: "/r",
        sandboxes: ["/a", "/b"],
        saved: ["/r", "/b", "/a"],
        current: "/x",
        pending: never,
      }),
    ).toEqual(["/r", "/b", "/a", "/x"])
  })

  test("places a pending stray right after the local workspace", () => {
    expect(
      arrangeWorkspaces({
        local: "/r",
        sandboxes: ["/a"],
        saved: ["/r", "/a"],
        current: "/x",
        pending: (directory) => directory === "/x",
      }),
    ).toEqual(["/r", "/x", "/a"])
  })
})

describe("workspace order helpers", () => {
  test("compares orders element by element", () => {
    expect(sameOrder(["a", "b"], ["a", "b"])).toBe(true)
    expect(sameOrder(["a", "b"], ["b", "a"])).toBe(false)
    expect(sameOrder(["a"], ["a", "b"])).toBe(false)
  })

  test("moves a workspace onto the drop target position", () => {
    expect(moveWorkspace(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"])
    expect(moveWorkspace(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"])
    expect(moveWorkspace(["a", "b"], "a", "a")).toBeUndefined()
    expect(moveWorkspace(["a", "b"], "z", "a")).toBeUndefined()
  })

  test("puts a created workspace right after the local one", () => {
    expect(orderWithCreated(["/r/", "/a", "/new"], "/r", "/new")).toEqual(["/r", "/new", "/a"])
    expect(orderWithCreated(undefined, "/r", "/new")).toEqual(["/r", "/new"])
  })

  test("lists expanded or active workspaces, local expanded by default", () => {
    expect(expandedWorkspaceDirs(["/r", "/a", "/b"], "/r", { "/a": true }, "/b")).toEqual(["/r", "/a", "/b"])
    expect(expandedWorkspaceDirs(["/r", "/a"], "/r", { "/r": false }, "")).toEqual([])
  })
})

describe("ownerOf", () => {
  const projects = [
    { worktree: "/a", sandboxes: ["/a-wt"] },
    { worktree: "/b", sandboxes: [] },
  ]

  test("finds the project owning a sandbox before matching a root", () => {
    expect(ownerOf("/a-wt", projects, () => undefined)?.worktree).toBe("/a")
    expect(ownerOf("/b", projects, () => undefined)?.worktree).toBe("/b")
  })

  test("falls back to the linked root, and to nothing for an empty directory", () => {
    expect(ownerOf("/elsewhere", projects, () => "/b")?.worktree).toBe("/b")
    expect(ownerOf("/elsewhere", projects, () => undefined)).toBeUndefined()
    expect(ownerOf("", projects, () => "/b")).toBeUndefined()
  })
})

describe("pickStartupProject", () => {
  test("opens the last project, or home, when nothing is listed", () => {
    expect(pickStartupProject([], "/last", "/home")).toBe("/last")
    expect(pickStartupProject([], undefined, "/home")).toBe("/home")
  })

  test("prefers the last project when it is listed, else the first", () => {
    const list = [{ worktree: "/a" }, { worktree: "/b" }]
    expect(pickStartupProject(list, "/b", "/home")).toBe("/b")
    expect(pickStartupProject(list, "/zzz", "/home")).toBe("/a")
  })
})

describe("startupDestination", () => {
  test("starts the app in a new chat in the home folder, not in the last project or session", () => {
    const list = [{ worktree: "/a" }, { worktree: "/b" }]
    expect(startupDestination(list, "/b", "/home")).toEqual({ directory: "/home", newSession: true })
    expect(startupDestination([], "/b", "/home")).toEqual({ directory: "/home", newSession: true })
    expect(startupDestination([], undefined, "/home")).toEqual({ directory: "/home", newSession: true })
  })

  test("falls back to the start-up project in a new session when the home folder is unknown", () => {
    const list = [{ worktree: "/a" }, { worktree: "/b" }]
    expect(startupDestination(list, "/b", "")).toEqual({ directory: "/b", newSession: true })
  })

  test("has no destination when there is no project and no home folder", () => {
    expect(startupDestination([], undefined, "")).toBeUndefined()
  })
})

describe("newChatDirectory", () => {
  test("starts a new chat in the home folder even after a project was used", () => {
    expect(newChatDirectory("/home", "/projects/app")).toBe("/home")
    expect(newChatDirectory("/home", undefined)).toBe("/home")
  })

  test("uses the last folder only when the home folder is unknown", () => {
    expect(newChatDirectory("", "/projects/app")).toBe("/projects/app")
    expect(newChatDirectory(undefined, undefined)).toBeUndefined()
  })
})
