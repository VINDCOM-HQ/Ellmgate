import { describe, expect, it } from "bun:test"
import { eventFilter, isTriggered, matchesPatterns, selectWorkflows, type TriggerContext } from "./triggers.ts"

const pullRequest = (changedFiles: string[], branch = "develop"): TriggerContext => ({
  event: "pull_request",
  branch,
  changedFiles,
})

describe("eventFilter", () => {
  it("reads a bare event name, a list and a map", () => {
    expect(eventFilter("pull_request", "pull_request")).toEqual({})
    expect(eventFilter("push", "pull_request")).toBeNull()
    expect(eventFilter(["push", "pull_request"], "pull_request")).toEqual({})
    expect(eventFilter({ workflow_dispatch: null }, "pull_request")).toBeNull()
    expect(eventFilter({ pull_request: null }, "pull_request")).toEqual({})
  })

  it("reads branch and path filters as lists", () => {
    expect(eventFilter({ pull_request: { branches: "develop", "paths-ignore": ["docs/**"] } }, "pull_request")).toEqual(
      {
        branches: ["develop"],
        branchesIgnore: undefined,
        paths: undefined,
        pathsIgnore: ["docs/**"],
        tagsOnly: false,
      },
    )
  })

  it("rejects a filter with the wrong shape", () => {
    expect(() => eventFilter({ pull_request: { paths: 3 } }, "pull_request")).toThrow()
  })
})

describe("matchesPatterns", () => {
  it("lets a later negation undo an earlier match", () => {
    expect(matchesPatterns("packages/a/README.md", ["packages/**", "!**/*.md"])).toBe(false)
    expect(matchesPatterns("packages/a/x.ts", ["packages/**", "!**/*.md"])).toBe(true)
  })

  it("keeps a single star inside one path segment", () => {
    expect(matchesPatterns("feat/x", ["*"])).toBe(false)
    expect(matchesPatterns("feat/x", ["feat/*"])).toBe(true)
  })
})

describe("isTriggered", () => {
  it("needs a changed file under the listed paths", () => {
    const filter = { paths: ["packages/gateway/**"] }
    expect(isTriggered(filter, pullRequest(["packages/gateway/src/main.rs"]))).toBe(true)
    expect(isTriggered(filter, pullRequest(["docs/x.md"]))).toBe(false)
  })

  it("skips when every changed file is ignored", () => {
    const filter = { pathsIgnore: ["docs/**"] }
    expect(isTriggered(filter, pullRequest(["docs/a.md", "docs/b.md"]))).toBe(false)
    expect(isTriggered(filter, pullRequest(["docs/a.md", "package.json"]))).toBe(true)
  })

  it("applies branch filters to the target branch", () => {
    expect(isTriggered({ branches: ["develop", "main"] }, pullRequest(["a"], "develop"))).toBe(true)
    expect(isTriggered({ branches: ["main"] }, pullRequest(["a"], "develop"))).toBe(false)
    expect(isTriggered({ branchesIgnore: ["develop"] }, pullRequest(["a"], "develop"))).toBe(false)
  })

  it("does not trigger a path-filtered workflow when nothing changed", () => {
    expect(isTriggered({ paths: ["**"] }, pullRequest([]))).toBe(false)
  })
})

describe("tag filters", () => {
  it("never starts a push workflow filtered only on tags for a branch push", () => {
    const filter = eventFilter({ push: { tags: ["v*"] } }, "push")
    expect(filter).not.toBeNull()
    expect(isTriggered(filter ?? {}, { event: "push", branch: "develop", changedFiles: ["a"] })).toBe(false)
  })

  it("keeps branch rules when a push filter names both branches and tags", () => {
    const filter = eventFilter({ push: { branches: ["develop"], tags: ["v*"] } }, "push")
    expect(isTriggered(filter ?? {}, { event: "push", branch: "develop", changedFiles: ["a"] })).toBe(true)
  })
})

describe("selectWorkflows", () => {
  it("returns only the workflows the event would start", () => {
    const workflows = [
      { file: "a.yml", text: 'on:\n  pull_request:\n    paths: ["packages/a/**"]\njobs: {}\n' },
      { file: "b.yml", text: "on:\n  push:\n    branches: [develop]\njobs: {}\n" },
      { file: "c.yml", text: "on: [pull_request]\njobs: {}\n" },
      { file: "d.yml", text: "on:\n  workflow_call: {}\njobs: {}\n" },
    ]
    expect(selectWorkflows(workflows, pullRequest(["packages/a/x.ts"]))).toEqual(["a.yml", "c.yml"])
  })
})
