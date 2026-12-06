import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { HOOKS_PATH, runSetup } from "./setup"
import { createTempRepo, type TempRepo } from "./testing/temp-repo.test-support"

const repos: TempRepo[] = []

afterEach(() => {
  for (const repo of repos.splice(0)) repo.dispose()
})

function repoWithHooks(): TempRepo {
  const repo = createTempRepo("repo-guard-setup")
  repos.push(repo)
  repo.write(`${HOOKS_PATH}/pre-commit`, "#!/bin/sh\nexit 0\n")
  return repo
}

function hooksPath(repo: TempRepo): string {
  try {
    return repo.git(["config", "--local", "--get", "core.hooksPath"]).trim()
  } catch {
    return ""
  }
}

describe("runSetup", () => {
  it("sets the local core.hooksPath in a temp repo", () => {
    const repo = repoWithHooks()
    expect(runSetup(repo.path, { fromPrepare: false, env: {} }).status).toBe("configured")
    expect(hooksPath(repo)).toBe(HOOKS_PATH)
    expect(runSetup(repo.path, { fromPrepare: false, env: {} }).status).toBe("unchanged")
  })

  it("refuses when GIT_DIR or GIT_WORK_TREE is set", () => {
    const repo = repoWithHooks()
    expect(runSetup(repo.path, { fromPrepare: false, env: { GIT_DIR: join(repo.path, ".git") } }).status).toBe(
      "refused",
    )
    expect(runSetup(repo.path, { fromPrepare: true, env: { GIT_WORK_TREE: repo.path } }).status).toBe("refused")
    expect(hooksPath(repo)).toBe("")
  })

  it("refuses outside the top level", () => {
    const repo = repoWithHooks()
    const nested = join(repo.path, "packages")
    mkdirSync(nested)
    expect(runSetup(nested, { fromPrepare: false, env: {} }).status).toBe("refused")
    expect(hooksPath(repo)).toBe("")
  })

  it("is a no-op under CI when run from prepare", () => {
    const repo = repoWithHooks()
    expect(runSetup(repo.path, { fromPrepare: true, env: { CI: "true" } }).status).toBe("skipped")
    expect(hooksPath(repo)).toBe("")
  })
})
