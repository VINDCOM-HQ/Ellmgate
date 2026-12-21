import { afterEach, describe, expect, it } from "bun:test"
import { copyFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { REPO_ROOT } from "../testing/helpers"
import { createTempRepo, withTempEnv, type TempRepo } from "../testing/temp-repo.test-support"
import { loadWorkspace, PRIVATE_CONFIG_ENV, PUBLIC_ALLOWLIST_DIR } from "../workspace"
import { ciDiff } from "./ci"
import { prePush } from "./hooks"

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const NO_SECRETS = { GUARD_SKIP: "secrets" }
const ALLOWLIST_FILE = `${PUBLIC_ALLOWLIST_DIR}/comments-ts.json`
const REVIEWED_COMMENT = "// reviewed"
const REVIEWED_LINE = `export const kept = 1 ${REVIEWED_COMMENT}`

function guardedRepo(): TempRepo {
  const repo = createTempRepo("repo-guard-commit-allowlist")
  cleanups.push(repo.dispose)
  for (const file of ["guard.config.json", "tools.lock.json", "package.json"]) {
    mkdirSync(dirname(join(repo.path, file)), { recursive: true })
    copyFileSync(join(REPO_ROOT, file), join(repo.path, file))
  }
  repo.write("src/a.ts", "export const a = 1\n")
  repo.git(["add", "."])
  repo.commit("chore: init")
  return repo
}

function allowlistFor(path: string): string {
  const entry = {
    path,
    match: { literal: REVIEWED_COMMENT },
    reason: "a reviewed comment kept for this test only",
    owner: "@VINDCOM-HQ/vindcom_eng",
    added: "2026-12-20",
  }
  return `${JSON.stringify({ rule: "comments-ts", entries: [entry] }, null, 2)}\n`
}

function commitAll(repo: TempRepo, message: string): string {
  repo.git(["add", "--all"])
  return repo.commit(message)
}

function renameReviewedFile(repo: TempRepo): void {
  repo.write("src/old.ts", `${REVIEWED_LINE}\n`)
  repo.write(ALLOWLIST_FILE, allowlistFor("src/old.ts"))
  commitAll(repo, "feat: add a reviewed comment")
  repo.git(["mv", "src/old.ts", "src/new.ts"])
  repo.write(ALLOWLIST_FILE, allowlistFor("src/new.ts"))
  commitAll(repo, "refactor: move the reviewed file")
}

describe("per-commit checks use the allowlist each commit carried", () => {
  it("passes a reviewed line whose file and entry later moved together", () => {
    const repo = guardedRepo()
    renameReviewedFile(repo)
    expect(ciDiff(loadWorkspace(repo.path), { base: "HEAD~2", head: "HEAD", perCommit: true })).toBe(0)
  })

  it("lets the pre-push hook through for the same moved file", () => {
    const repo = guardedRepo()
    const base = repo.git(["rev-parse", "HEAD"]).trim()
    renameReviewedFile(repo)
    const head = repo.git(["rev-parse", "HEAD"]).trim()
    const stdin = `refs/heads/main ${head} refs/heads/main ${base}\n`
    expect(prePush(loadWorkspace(repo.path), stdin, NO_SECRETS)).toBe(0)
  })

  it("still rejects a commit whose finding was only allowlisted by a later commit", () => {
    const repo = guardedRepo()
    repo.write("src/old.ts", `${REVIEWED_LINE}\n`)
    commitAll(repo, "feat: add an unreviewed comment")
    repo.write(ALLOWLIST_FILE, allowlistFor("src/old.ts"))
    commitAll(repo, "chore: allowlist the comment afterwards")
    const workspace = loadWorkspace(repo.path)
    expect(ciDiff(workspace, { base: "HEAD~2", head: "HEAD", perCommit: true })).toBe(1)
    expect(ciDiff(workspace, { base: "HEAD~1", head: "HEAD", perCommit: true })).toBe(0)
    expect(ciDiff(workspace, { base: "HEAD~2", head: "HEAD", perCommit: false })).toBe(0)
  })

  it("judges the whole range against today's allowlist", () => {
    const repo = guardedRepo()
    repo.write("src/old.ts", `${REVIEWED_LINE}\n`)
    repo.write(ALLOWLIST_FILE, allowlistFor("src/old.ts"))
    commitAll(repo, "feat: add a reviewed comment")
    repo.write(ALLOWLIST_FILE, allowlistFor("src/elsewhere.ts"))
    commitAll(repo, "chore: point the entry elsewhere")
    const workspace = loadWorkspace(repo.path)
    expect(ciDiff(workspace, { base: "HEAD~2", head: "HEAD", perCommit: true })).toBe(0)
    expect(ciDiff(workspace, { base: "HEAD~2", head: "HEAD", perCommit: false })).toBe(1)
  })

  it("reads the private overlay's allowlist from each commit too", () => {
    const repo = guardedRepo()
    const overlay = { version: 1, scope: "all", allowlistDir: "overlay/guard/allowlist" }
    repo.write("overlay/guard/private.json", `${JSON.stringify(overlay)}\n`)
    repo.write("src/old.ts", `${REVIEWED_LINE}\n`)
    repo.write("overlay/guard/allowlist/comments-ts.json", allowlistFor("src/old.ts"))
    commitAll(repo, "feat: add a privately reviewed comment")
    repo.git(["mv", "src/old.ts", "src/new.ts"])
    repo.write("overlay/guard/allowlist/comments-ts.json", allowlistFor("src/new.ts"))
    commitAll(repo, "refactor: move the privately reviewed file")
    const result = withTempEnv({ [PRIVATE_CONFIG_ENV]: "overlay/guard/private.json" }, () =>
      ciDiff(loadWorkspace(repo.path), { base: "HEAD~2", head: "HEAD", perCommit: true }),
    )
    expect(result).toBe(0)
  })

  it("refuses a commit whose allowlist does not parse", () => {
    const repo = guardedRepo()
    repo.write(ALLOWLIST_FILE, "{ not json")
    commitAll(repo, "chore: break the allowlist")
    repo.write(ALLOWLIST_FILE, allowlistFor("src/old.ts"))
    commitAll(repo, "fix: repair the allowlist")
    expect(() => ciDiff(loadWorkspace(repo.path), { base: "HEAD~2", head: "HEAD", perCommit: true })).toThrow(
      /comments-ts\.json/,
    )
  })
})
