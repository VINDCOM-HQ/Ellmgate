import { afterEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../packages/platform-core/src/testing/scratch-dir"
import { parseEditions } from "./editions"
import {
  copyTree,
  describeExportProblems,
  gitSafeEnv,
  listTrackedFiles,
  listUntrackedFiles,
  communityFiles,
  manifestRewrittenByExport,
  trustedTempRoot,
  untrackedCommunityFiles,
} from "./tree"

const editions = parseEditions({
  enterpriseRoot: "ee",
  communityExport: { excludePaths: ["ee", "internal"] },
  enterprise: [],
})

const scratches: ScratchDir[] = []

afterEach(() => {
  scratches.splice(0).forEach((scratch) => removeScratchDirSync(scratch))
})

function runGit(args: readonly string[], cwd: string): string {
  const result = spawnSync("git", args, { cwd, env: gitSafeEnv(), encoding: "utf8" })
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`)
  return result.stdout
}

function writeFile(root: string, file: string, content = "x\n"): void {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), content)
}

function tempRepo(tracked: readonly string[]): string {
  const scratch = createScratchDirSync("tree-preflight")
  scratches.push(scratch)
  const root = join(scratch.path, "repo")
  mkdirSync(root)
  runGit(["init", "--quiet", "--initial-branch=main"], root)
  const top = runGit(["rev-parse", "--show-toplevel"], root).trim()
  expect(realpathSync.native(top)).toBe(realpathSync.native(root))
  tracked.forEach((file) => writeFile(root, file))
  runGit(["add", "--", ...tracked], root)
  return root
}

function exportProblems(root: string, out: string): string[] {
  const tracked = listTrackedFiles(root)
  const untracked = untrackedCommunityFiles(tracked, listUntrackedFiles(root), editions)
  const copied = copyTree(root, out, communityFiles(tracked, editions))
  return describeExportProblems({ missing: copied.missing, untracked })
}

describe("export preflight against a temporary repository", () => {
  it("passes a clean tree", () => {
    const root = tempRepo(["packages/a/src/index.ts", ".gitignore"])
    expect(exportProblems(root, join(root, "..", "out"))).toEqual([])
  })

  it("fails and names a tracked file deleted from the working tree", () => {
    const root = tempRepo(["packages/a/src/index.ts", "assets/brand/logo.svg"])
    rmSync(join(root, "assets/brand/logo.svg"))
    expect(exportProblems(root, join(root, "..", "out"))).toEqual([
      "tracked but missing from the working tree: assets/brand/logo.svg",
    ])
  })

  it("fails and names an untracked file under packages/", () => {
    const root = tempRepo(["packages/a/src/index.ts"])
    writeFile(root, "packages/a/src/new-module.ts")
    expect(exportProblems(root, join(root, "..", "out"))).toEqual([
      "untracked and not ignored under an exported path: packages/a/src/new-module.ts",
    ])
  })

  it("ignores ignored files, excluded trees and marked directories", () => {
    const root = tempRepo([".gitignore", "packages/a/src/index.ts", "notes/.community-exclude"])
    writeFileSync(join(root, ".gitignore"), "*.local.ts\nlogs/\n")
    writeFile(root, "packages/a/src/debug.local.ts")
    writeFile(root, "packages/a/logs/run.log")
    writeFile(root, "ee/example-feature/src/new.ts")
    writeFile(root, "internal/plan.md")
    writeFile(root, "notes/draft.md")
    expect(exportProblems(root, join(root, "..", "out"))).toEqual([])
  })
})

describe("manifestRewrittenByExport", () => {
  const withPackage = parseEditions({
    enterpriseRoot: "ee",
    communityExport: { excludePaths: ["ee"] },
    enterprise: [{ id: "example-feature", path: "ee/example-feature", npm: "@vindcom/example-feature" }],
  })

  it("reports a manifest that names an Enterprise package or workspace", () => {
    expect(
      manifestRewrittenByExport({ dependencies: { "@vindcom/example-feature": "workspace:*" } }, withPackage),
    ).toBe(true)
    expect(manifestRewrittenByExport({ workspaces: ["packages/*", "ee/*"] }, withPackage)).toBe(true)
  })

  it("leaves a Community-only manifest alone", () => {
    expect(manifestRewrittenByExport({ name: "x", dependencies: { zod: "4.6.7" } }, withPackage)).toBe(false)
    expect(manifestRewrittenByExport({ workspaces: ["packages/*"] }, withPackage)).toBe(false)
  })
})

describe("the Community check's temp root", () => {
  it("keeps the copy out of the shared /tmp on Linux and macOS, so trusted-path tests see a chain the user owns", () => {
    expect(trustedTempRoot("linux", "/home/runner")).toBe(join("/home/runner", ".cache", "ellmgate-community-check"))
    expect(trustedTempRoot("darwin", "/Users/dev")).toBe(join("/Users/dev", ".cache", "ellmgate-community-check"))
  })

  it("leaves Windows on its short drive-root copy", () => {
    expect(trustedTempRoot("win32", "C:\\Users\\dev")).toBeNull()
  })

  it("is set before the work folder is made", async () => {
    const check = await Bun.file(join(import.meta.dir, "..", "community-build-check.ts")).text()
    const main = check.slice(check.indexOf("async function main()"))
    expect(main.indexOf("useTrustedTempRoot()")).toBeGreaterThan(-1)
    expect(main.indexOf("useTrustedTempRoot()")).toBeLessThan(main.indexOf("makeWorkDir("))
    expect(check).toContain("mkdirSync(root, { recursive: true, mode: 0o700 })")
  })
})
