import { afterEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { REPO_ROOT } from "../testing/helpers"
import { createTempRepo, type TempRepo } from "../testing/temp-repo.test-support"
import { loadWorkspace, PUBLIC_ALLOWLIST_DIR } from "../workspace"
import { ciDiff, ciRepo } from "./ci"
import { commitMsg, parsePushUpdates, preCommit, prePush } from "./hooks"

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const NO_SECRETS = { GUARD_SKIP: "secrets" }

function guardedRepo(): TempRepo {
  const repo = createTempRepo("repo-guard-modes")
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

function cloneOf(repo: TempRepo): TempRepo {
  const clone = createTempRepo("repo-guard-clone")
  cleanups.push(clone.dispose)
  clone.git(["fetch", "--quiet", repo.path, "main:refs/remotes/origin/main"])
  clone.git(["checkout", "--quiet", "-B", "main", "origin/main"])
  return clone
}

const CLI_SUBPROCESS_TIMEOUT_MS = 30_000

describe("pre-commit", () => {
  it("blocks a staged comment and passes once it is removed", () => {
    const repo = guardedRepo()
    repo.write("src/a.ts", "export const a = 1\n// explain\n")
    repo.git(["add", "src/a.ts"])
    expect(preCommit(loadWorkspace(repo.path), NO_SECRETS)).toBe(1)
    repo.write("src/a.ts", "export const a = 2\n")
    repo.git(["add", "src/a.ts"])
    expect(preCommit(loadWorkspace(repo.path), NO_SECRETS)).toBe(0)
  })

  it("checks the index even when the working tree is clean of the problem", () => {
    const repo = guardedRepo()
    repo.write("src/a.ts", "export const a = 1\nconsole.log(a)\n")
    repo.git(["add", "src/a.ts"])
    repo.write("src/a.ts", "export const a = 1\n")
    expect(preCommit(loadWorkspace(repo.path), NO_SECRETS)).toBe(1)
  })

  it("fails closed when gitleaks is unavailable", () => {
    const repo = guardedRepo()
    const previous = process.env.ELLMGATE_GUARD_CACHE
    process.env.ELLMGATE_GUARD_CACHE = join(repo.path, ".no-cache")
    try {
      expect(preCommit(loadWorkspace(repo.path), {})).toBe(1)
    } finally {
      if (previous === undefined) delete process.env.ELLMGATE_GUARD_CACHE
      else process.env.ELLMGATE_GUARD_CACHE = previous
    }
  })
})

describe("commit-msg", () => {
  it("rejects a non-conventional subject and adds the skip trailer", () => {
    const repo = guardedRepo()
    const file = join(repo.path, ".git", "COMMIT_EDITMSG")
    writeFileSync(file, "did things\n")
    expect(commitMsg(loadWorkspace(repo.path), file, NO_SECRETS)).toBe(1)
    writeFileSync(file, "feat: add a thing\n")
    expect(commitMsg(loadWorkspace(repo.path), file, { GUARD_SKIP: "secrets,pii" })).toBe(0)
    expect(readFileSync(file, "utf8")).toContain("Guard-Skipped: pii, secrets")
  })
})

describe("ci-diff", () => {
  it("re-checks every commit in the range on a clone and names the failing one", () => {
    const repo = guardedRepo()
    repo.write("src/b.ts", "export const b = 1 // why\n")
    repo.git(["add", "."])
    repo.commit("feat: add b")
    repo.write("src/b.ts", "export const b = 1\n")
    repo.git(["add", "."])
    repo.commit("fix: drop the comment")
    const clone = cloneOf(repo)
    const workspace = loadWorkspace(clone.path)
    expect(ciDiff(workspace, { base: "HEAD~2", head: "HEAD", perCommit: true })).toBe(1)
    expect(ciDiff(workspace, { base: "HEAD~2", head: "HEAD", perCommit: false })).toBe(0)
    expect(ciDiff(workspace, { base: "HEAD~1", head: "HEAD", perCommit: true })).toBe(0)
  })

  it("rejects a commit with a non-conventional message", () => {
    const repo = guardedRepo()
    repo.write("src/c.ts", "export const c = 1\n")
    repo.git(["add", "."])
    repo.commit("added c")
    expect(ciDiff(loadWorkspace(repo.path), { base: "HEAD~1", head: "HEAD", perCommit: true })).toBe(1)
  })

  it(
    "runs through the CLI entry point",
    () => {
      const repo = guardedRepo()
      repo.write("src/d.ts", "export const d = 1\n")
      repo.git(["add", "."])
      repo.commit("feat: add d")
      const cli = join(REPO_ROOT, "packages", "repo-guard", "src", "cli.ts")
      const result = spawnSync(
        process.execPath,
        [cli, "ci-diff", "--base", "HEAD~1", "--head", "HEAD", "--per-commit"],
        {
          cwd: repo.path,
          encoding: "utf8",
        },
      )
      expect(result.status).toBe(0)
      expect(result.stdout).toContain("1 commit(s) checked")
    },
    CLI_SUBPROCESS_TIMEOUT_MS,
  )
})

describe("ci-repo", () => {
  it("fails on findings, stale allowlist entries and expired entries", () => {
    const repo = guardedRepo()
    expect(ciRepo(loadWorkspace(repo.path), { rev: "HEAD", writeBaseline: false, tighten: false, strict: false })).toBe(
      0,
    )
    const allow = {
      rule: "comments-ts",
      entries: [
        {
          path: "src/none.ts",
          reason: "an entry that matches nothing at all",
          owner: "@VINDCOM-HQ/vindcom_eng",
          added: "2026-01-01",
        },
      ],
    }
    mkdirSync(join(repo.path, PUBLIC_ALLOWLIST_DIR), { recursive: true })
    writeFileSync(join(repo.path, PUBLIC_ALLOWLIST_DIR, "comments-ts.json"), JSON.stringify(allow))
    expect(ciRepo(loadWorkspace(repo.path), { rev: "HEAD", writeBaseline: false, tighten: false, strict: false })).toBe(
      1,
    )
  })

  it("writes a baseline that makes legacy findings pass", () => {
    const repo = guardedRepo()
    repo.write("src/e.ts", "// legacy\nexport const e = 1\n")
    repo.git(["add", "."])
    repo.commit("chore: legacy")
    const options = { rev: "HEAD", writeBaseline: false, tighten: false, strict: false }
    expect(ciRepo(loadWorkspace(repo.path), options)).toBe(1)
    expect(ciRepo(loadWorkspace(repo.path), { ...options, writeBaseline: true })).toBe(0)
    expect(ciRepo(loadWorkspace(repo.path), options)).toBe(0)
  })
})

describe("pre-push", () => {
  it("parses ref updates and ignores deletions", () => {
    const zero = "0".repeat(40)
    const updates = parsePushUpdates(
      `refs/heads/a ${"a".repeat(40)} refs/heads/a ${zero}\nrefs/heads/b ${zero} refs/heads/b ${"b".repeat(40)}\n`,
    )
    expect(updates).toEqual([{ localSha: "a".repeat(40), remoteSha: zero }])
  })

  it("re-checks commits that skipped the pre-commit hook", () => {
    const repo = guardedRepo()
    const base = repo.git(["rev-parse", "HEAD"]).trim()
    repo.write("src/f.ts", "export const f: any = 1\n")
    repo.git(["add", "."])
    const head = repo.commit("feat: add f")
    const stdin = `refs/heads/main ${head} refs/heads/main ${base}\n`
    expect(prePush(loadWorkspace(repo.path), stdin, NO_SECRETS)).toBe(1)
  })

  it("skips commits that a remote already has when a pushed branch fast-forwards to them", () => {
    const repo = guardedRepo()
    const base = repo.git(["rev-parse", "HEAD"]).trim()
    repo.git(["checkout", "--quiet", "-b", "develop"])
    repo.write("src/f.ts", "export const f: any = 1\n")
    repo.git(["add", "."])
    repo.commit("feat: add f")
    repo.git(["checkout", "--quiet", "-b", "side", base])
    repo.write("src/g.ts", "export const g = 1\n")
    repo.git(["add", "."])
    repo.commit("feat: add g")
    repo.git(["checkout", "--quiet", "develop"])
    repo.git(["merge", "--quiet", "--no-ff", "-m", "chore: merge side", "side"])
    const head = repo.git(["rev-parse", "HEAD"]).trim()
    repo.git(["update-ref", "refs/remotes/origin/develop", head])
    repo.git(["checkout", "--quiet", "main"])
    repo.git(["merge", "--quiet", "--ff-only", "develop"])
    const stdin = `refs/heads/main ${head} refs/heads/main ${base}\n`
    expect(prePush(loadWorkspace(repo.path), stdin, NO_SECRETS)).toBe(0)
  })
})
