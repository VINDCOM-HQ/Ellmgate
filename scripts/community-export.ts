import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { enterpriseNpmNames, loadEditions, type Editions } from "./community/editions"
import { COMMUNITY_LOCKFILE, enterpriseLockEntries, parseBunLock } from "./community/lockfile"
import { printResult, staticScanResult } from "./community/report"
import { scanTree } from "./community/static-scan"
import { runCommand, type StepResult } from "./community/steps"
import {
  applyCommunityTransforms,
  communityFiles,
  copyTree,
  describeExportProblems,
  initGitRepo,
  trackCopiedFiles,
  listTrackedFiles,
  listUntrackedFiles,
  trackedChanges,
  untrackedCommunityFiles,
} from "./community/tree"

const USAGE = `bun run export:community --out <empty directory outside the repository> [--allow-dirty] [--skip-lockfile]
Writes the publishable Community tree. It never pushes or adds a remote.`

function valueAfter(argv: readonly string[], flag: string): string | null {
  const index = argv.indexOf(flag)
  return index === -1 ? null : (argv[index + 1] ?? null)
}

function fail(message: string): never {
  process.stderr.write(`${message}\n${USAGE}\n`)
  process.exit(2)
}

function failWith(problems: readonly string[]): never {
  process.stderr.write(
    `${problems.join("\n")}\nexport refused: stage or remove these paths so the export matches the commit\n`,
  )
  process.exit(1)
}

function lockfileCommunityOnly(out: string, editions: Editions): StepResult {
  const started = Date.now()
  const entries = enterpriseLockEntries(
    parseBunLock(readFileSync(join(out, COMMUNITY_LOCKFILE), "utf8")),
    editions.excludePaths,
    new Set(enterpriseNpmNames(editions)),
  )
  return {
    name: "bun.lock has no Enterprise entries",
    ok: entries.length === 0,
    skipped: false,
    durationMs: Date.now() - started,
    detail: entries.slice(0, 50).join("\n"),
    logFile: null,
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const repoRoot = resolve(import.meta.dir, "..")
  const outArg = valueAfter(argv, "--out")
  if (!outArg) fail("--out is required")
  const out = resolve(outArg)
  if (out === repoRoot || out.startsWith(`${repoRoot}\\`) || out.startsWith(`${repoRoot}/`)) {
    fail("--out must be outside the repository")
  }
  if (existsSync(out) && readdirSync(out).length > 0) fail("--out must be empty or absent")
  const dirty = trackedChanges(repoRoot)
  if (dirty.length > 0 && !argv.includes("--allow-dirty")) {
    fail(`tracked files have uncommitted changes (${dirty.length}); commit them or pass --allow-dirty`)
  }

  const editions = loadEditions(repoRoot)
  const tracked = listTrackedFiles(repoRoot)
  const untracked = untrackedCommunityFiles(tracked, listUntrackedFiles(repoRoot), editions)
  if (untracked.length > 0) failWith(describeExportProblems({ missing: [], untracked }))
  const files = communityFiles(tracked, editions)
  mkdirSync(out, { recursive: true })
  const copied = copyTree(repoRoot, out, files)
  if (copied.missing.length > 0) failWith(describeExportProblems({ missing: copied.missing, untracked: [] }))
  initGitRepo(out)
  const transforms = applyCommunityTransforms(out, files, editions)
  trackCopiedFiles(out)
  process.stdout.write(
    `exported ${copied.copied} files to ${out}; ${transforms.manifests.length} manifest(s) rewritten${transforms.editions ? ", editions registry pruned" : ""}\n`,
  )

  const scanStarted = Date.now()
  const scan = staticScanResult(scanTree(out, files, editions), Date.now() - scanStarted, null)
  printResult(scan)

  if (!argv.includes("--skip-lockfile")) {
    const lock = await runCommand(
      { name: "regenerate bun.lock", cwd: out, argv: ["bun", "install", "--lockfile-only", "--no-progress"] },
      resolve(out, "..", `${out.split(/[\\/]/).pop() ?? "community"}-export-logs`),
    )
    printResult(lock)
    if (!lock.ok) return 1
    const lockCheck = lockfileCommunityOnly(out, editions)
    printResult(lockCheck)
    if (!lockCheck.ok) return 1
  }
  process.stdout.write("Community tree ready. Nothing was pushed.\n")
  return scan.ok ? 0 : 1
}

process.exit(await main())
