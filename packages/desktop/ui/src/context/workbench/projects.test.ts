import { describe, expect, test } from "bun:test"
import type { Workspace } from "@ellmgate-ai/sdk"
import { describeProject, resolveRoot, sandboxParents, withAssignedColor } from "./projects"

const entry = { worktree: "/repo", expanded: true }

describe("project roots", () => {
  test("maps every sandbox to its owning worktree", () => {
    const parents = sandboxParents([
      { worktreePath: "/repo", sandboxPaths: ["/repo-a", "/repo-b"] },
      { worktreePath: "/other" },
    ])
    expect([...parents.entries()]).toEqual([
      ["/repo-a", "/repo"],
      ["/repo-b", "/repo"],
    ])
  })

  test("climbs nested sandboxes to the outermost root", () => {
    const parents = new Map([
      ["/c", "/b"],
      ["/b", "/a"],
    ])
    expect(resolveRoot(parents, "/c")).toBe("/a")
    expect(resolveRoot(parents, "/z")).toBe("/z")
  })

  test("falls back to the original directory on a cycle", () => {
    const parents = new Map([
      ["/a", "/b"],
      ["/b", "/a"],
    ])
    expect(resolveRoot(parents, "/a")).toBe("/a")
  })
})

describe("describeProject", () => {
  test("merges server metadata with the stored icon", () => {
    const metadata = { id: "p1", worktreePath: "/repo", name: "Repo", icon: { color: "mint" } } as unknown as Workspace
    const project = describeProject({ entry, linkedId: "p1", metadata, storedIcon: "data:icon" })
    expect(project.id).toBe("p1")
    expect(project.name).toBe("Repo")
    expect(project.icon).toEqual({ url: undefined, override: "data:icon", color: "mint" })
  })

  test("treats local overrides without server metadata as the global project", () => {
    const project = describeProject({ entry, local: { name: "Mine", icon: { color: "pink" } } })
    expect(project.id).toBe("global")
    expect(project.name).toBe("Mine")
    expect(project.icon).toEqual({ url: undefined, override: undefined, color: "pink" })
  })

  test("keeps a plain entry when there is nothing to override", () => {
    const project = describeProject({ entry })
    expect(project.id).toBeUndefined()
    expect(project.worktree).toBe("/repo")
  })
})

describe("withAssignedColor", () => {
  test("prefers the project colour, then the assigned one", () => {
    expect(withAssignedColor({ ...entry, icon: { color: "lime" } }, "pink").icon?.color).toBe("lime")
    expect(withAssignedColor({ ...entry }, "pink").icon).toEqual({ color: "pink" })
    const bare = { ...entry }
    expect(withAssignedColor(bare)).toBe(bare)
  })
})
