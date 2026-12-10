import { mkdirSync, readFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { enterpriseNpmNames, loadEditions } from "./community/editions"
import { diffLockfiles, parseBunLock } from "./community/lockfile"
import { printResult, staticScanResult, writeSummary } from "./community/report"
import { runSmoke } from "./community/smoke"
import { scanTree } from "./community/static-scan"
import {
  bunTestSpecs,
  createDesktopSidecarPlaceholders,
  runCommand,
  runSequence,
  rustSpecs,
  skippedStep,
  type StepResult,
} from "./community/steps"
import {
  applyCommunityTransforms,
  communityFiles,
  copyTree,
  describeExportProblems,
  initGitRepo,
  trackCopiedFiles,
  listTrackedFiles,
  listUntrackedFiles,
  makeWorkDir,
  removeWorkDir,
  trustedTempRoot,
  untrackedCommunityFiles,
} from "./community/tree"

type Options = {
  readonly staticOnly: boolean
  readonly skipTypecheck: boolean
  readonly skipBuilds: boolean
  readonly skipTests: boolean
  readonly skipRust: boolean
  readonly smoke: boolean
  readonly logDir: string
  readonly cargoTargetDir: string
}

const USAGE = `bun run check:community [--static-only] [--skip-typecheck] [--skip-builds] [--skip-tests]
                       [--skip-rust] [--smoke] [--log-dir <dir>] [--cargo-target-dir <dir>]
--smoke reads COMMUNITY_CHECK_DATABASE_URL and COMMUNITY_CHECK_REDIS_URL.`

function valueAfter(argv: readonly string[], flag: string): string | null {
  const index = argv.indexOf(flag)
  return index === -1 ? null : (argv[index + 1] ?? null)
}

function parseOptions(argv: readonly string[]): Options {
  const known = new Set([
    "--static-only",
    "--skip-typecheck",
    "--skip-builds",
    "--skip-tests",
    "--skip-rust",
    "--smoke",
    "--log-dir",
    "--cargo-target-dir",
  ])
  const unknown = argv.filter(
    (arg, index) => arg.startsWith("--") && !known.has(arg) && !known.has(argv[index - 1] ?? ""),
  )
  if (unknown.length > 0 || argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`)
    process.exit(unknown.length > 0 ? 2 : 0)
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const shortRoot = process.platform === "win32" ? `${process.env.SystemDrive ?? "C:"}\\` : tmpdir()
  return {
    staticOnly: argv.includes("--static-only"),
    skipTypecheck: argv.includes("--skip-typecheck"),
    skipBuilds: argv.includes("--skip-builds"),
    skipTests: argv.includes("--skip-tests"),
    skipRust: argv.includes("--skip-rust"),
    smoke: argv.includes("--smoke"),
    logDir: valueAfter(argv, "--log-dir") ?? join(tmpdir(), "ellmgate-community-check", stamp),
    cargoTargetDir:
      valueAfter(argv, "--cargo-target-dir") ??
      process.env.COMMUNITY_CHECK_CARGO_TARGET_DIR ??
      join(shortRoot, "ecc-target"),
  }
}

function lockfileStep(
  root: string,
  beforeText: string,
  editionsNames: readonly string[],
  excludePaths: readonly string[],
): StepResult {
  const started = Date.now()
  const after = parseBunLock(readFileSync(join(root, "bun.lock"), "utf8"))
  const diff = diffLockfiles(parseBunLock(beforeText), after, excludePaths, new Set(editionsNames))
  const problems = [
    ...diff.unexpectedRemovals.map((key) => `non-Enterprise package removed: ${key}`),
    ...diff.unexpectedWorkspaceRemovals.map((path) => `non-Enterprise workspace removed: ${path}`),
  ]
  const added =
    diff.addedPackages.length > 0 ? `\nadded or re-hoisted: ${diff.addedPackages.slice(0, 50).join(", ")}` : ""
  return {
    name: "lockfile loses only Enterprise entries",
    ok: problems.length === 0,
    skipped: false,
    durationMs: Date.now() - started,
    detail: `${diff.removedPackages.length} package(s) and ${diff.removedWorkspaces.length} workspace(s) removed${added}${problems.length > 0 ? `\n${problems.join("\n")}` : ""}`,
    logFile: null,
  }
}

function useTrustedTempRoot(): void {
  const root = trustedTempRoot(process.platform, homedir())
  if (root === null) return
  mkdirSync(root, { recursive: true, mode: 0o700 })
  process.env.TMPDIR = root
}

async function main(): Promise<number> {
  useTrustedTempRoot()
  const options = parseOptions(process.argv.slice(2))
  const repoRoot = join(import.meta.dir, "..")
  const editions = loadEditions(repoRoot)
  const tracked = listTrackedFiles(repoRoot)
  const untracked = untrackedCommunityFiles(tracked, listUntrackedFiles(repoRoot), editions)
  const files = communityFiles(tracked, editions)
  mkdirSync(options.logDir, { recursive: true })
  mkdirSync(options.cargoTargetDir, { recursive: true })
  const scratch = makeWorkDir("ecc")
  const work = scratch.path
  const results: StepResult[] = []
  const record = (result: StepResult) => {
    printResult(result)
    results.push(result)
  }
  process.stdout.write(`community copy: ${work}\nlogs: ${options.logDir}\n`)
  try {
    const copyStarted = Date.now()
    const copied = copyTree(repoRoot, work, files)
    initGitRepo(work)
    const transforms = applyCommunityTransforms(work, files, editions)
    trackCopiedFiles(work)
    const problems = describeExportProblems({ missing: copied.missing, untracked })
    record({
      name: "copy tracked Community files",
      ok: problems.length === 0,
      skipped: false,
      durationMs: Date.now() - copyStarted,
      detail: problems.join("\n"),
      logFile: null,
    })
    if (problems.length > 0) return 1
    process.stdout.write(
      `    ${copied.copied} files, ${copied.missing.length} tracked but absent, ${transforms.manifests.length} manifest(s) rewritten${transforms.editions ? ", editions registry pruned" : ""}\n`,
    )
    const scanStarted = Date.now()
    record(staticScanResult(scanTree(work, files, editions), Date.now() - scanStarted, options.logDir))
    if (options.staticOnly) return results.every((result) => result.ok) ? 0 : 1

    const env = { ADMIN_CONSOLE_DOTENV_DISABLED: "1", CARGO_TARGET_DIR: options.cargoTargetDir, CI: "1" }
    const lockBefore = readFileSync(join(work, "bun.lock"), "utf8")
    const install = await runCommand(
      { name: "bun install", cwd: work, argv: ["bun", "install", "--no-progress"], env },
      options.logDir,
    )
    record(install)
    if (!install.ok) return 1
    record(lockfileStep(work, lockBefore, enterpriseNpmNames(editions), editions.excludePaths))

    if (options.skipTypecheck) record(skippedStep("bun turbo typecheck", "--skip-typecheck"))
    else
      record(
        await runCommand(
          { name: "bun turbo typecheck", cwd: work, argv: ["bun", "turbo", "typecheck"], env },
          options.logDir,
        ),
      )

    if (options.skipBuilds) record(skippedStep("admin console and WebUI builds", "--skip-builds"))
    else {
      await runSequence(
        [
          {
            name: "build admin console",
            cwd: join(work, "packages/admin-console"),
            argv: ["bun", "run", "build"],
            env,
          },
          { name: "build webui", cwd: join(work, "packages/webui"), argv: ["bun", "run", "build"], env },
        ],
        options.logDir,
        record,
      )
    }

    if (options.skipTests) record(skippedStep("scoped bun tests", "--skip-tests"))
    else await runSequence(bunTestSpecs(work, env), options.logDir, record)

    if (options.skipRust) record(skippedStep("cargo build/test/clippy", "--skip-rust"))
    else {
      createDesktopSidecarPlaceholders(work)
      await runSequence(rustSpecs(work, env), options.logDir, record)
    }

    if (!options.smoke)
      record(skippedStep("smoke test", "pass --smoke with COMMUNITY_CHECK_DATABASE_URL and COMMUNITY_CHECK_REDIS_URL"))
    else {
      const databaseUrl = process.env.COMMUNITY_CHECK_DATABASE_URL
      const redisUrl = process.env.COMMUNITY_CHECK_REDIS_URL
      if (!databaseUrl || !redisUrl) {
        record({
          name: "smoke test",
          ok: false,
          skipped: false,
          durationMs: 0,
          detail: "COMMUNITY_CHECK_DATABASE_URL and COMMUNITY_CHECK_REDIS_URL are required",
          logFile: null,
        })
      } else {
        const smoke = await runSmoke({
          root: work,
          cargoTargetDir: options.cargoTargetDir,
          databaseUrl,
          redisUrl,
          logDir: options.logDir,
          enterpriseNpmNames: enterpriseNpmNames(editions),
        })
        smoke.forEach(record)
      }
    }
    return results.every((result) => result.ok) ? 0 : 1
  } finally {
    removeWorkDir(scratch)
    const summary = writeSummary(options.logDir, results)
    const failed = results.filter((result) => !result.ok).length
    process.stdout.write(`\ncommunity copy removed. ${failed} failing step(s). summary: ${summary}\n`)
  }
}

process.exit(await main())
