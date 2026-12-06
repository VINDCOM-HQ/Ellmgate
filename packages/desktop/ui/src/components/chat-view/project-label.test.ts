import { describe, expect, test } from "bun:test"
import { projectLabel } from "./project-label"

const projects = [
  { name: "Ellmgate", worktree: "/work/ellmgate", sandboxPaths: ["/work/ellmgate-sandbox"] },
  { worktree: "/work/unnamed" },
]

describe("projectLabel", () => {
  test("uses the project name for a worktree or sandbox", () => {
    expect(projectLabel("/work/ellmgate", projects)).toBe("Ellmgate")
    expect(projectLabel("/work/ellmgate-sandbox", projects)).toBe("Ellmgate")
  })

  test("falls back to the worktree folder name", () => {
    expect(projectLabel("/work/unnamed", projects)).toBe("unnamed")
  })

  test("falls back to the directory name for unknown folders", () => {
    expect(projectLabel("/elsewhere/repo", projects)).toBe("repo")
  })
})
