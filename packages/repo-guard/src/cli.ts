#!/usr/bin/env bun
import { resolve } from "node:path"
import { bootstrapTools, hookTools } from "./bootstrap"
import { topLevel } from "./git"
import { ciDiff, ciRepo } from "./modes/ci"
import { doctor } from "./modes/doctor"
import { commitMsg, preCommit, prePush } from "./modes/hooks"
import { secretStep } from "./modes/secrets-step"
import { secretsTree } from "./modes/secrets-tree"
import { reportSecretPolicy, stepSummarySink } from "./secret-policy"
import { readTruffleHogReport } from "./trufflehog-report"
import { writeErr, writeOut } from "./output"
import type { SecretScanTarget } from "./secrets"
import { setupMain } from "./setup"
import { INDEX_REV } from "./sources"
import { defaultCacheRoot, loadToolsLock } from "./tools-lock"
import { loadWorkspace } from "./workspace"

const USAGE = `usage: bun packages/repo-guard/src/cli.ts <mode> [options]
modes:
  pre-commit | pre-merge-commit          check staged blobs (added lines) and run gitleaks on the index
  commit-msg <message-file>              conventional subject, PII and secrets in the message
  pre-push <remote> <url>                re-check every commit being pushed (reads git's stdin)
  ci-diff --base <rev> --head <rev> [--per-commit] [--root <dir>]
  ci-repo [--rev <rev>|--index] [--write-baseline|--tighten] [--strict] [--root <dir>]
  secrets --staged | --range <a..b> | --dir <path> | --tree <rev> [--write-baseline] [--ci] [--root <dir>]
  trufflehog-report --input <jsonl> [--strip-prefix <dir>] [--label <text>]
  bootstrap [--tool <name>]... [--all]   download pinned tools into the guard cache (SHA-256 verified)
  setup                                  point core.hooksPath at .githooks for this clone
  doctor                                 report hooks, Bun, pinned scanner and signing status`

function valueAfter(argv: readonly string[], flag: string): string | null {
  const index = argv.indexOf(flag)
  return index === -1 ? null : (argv[index + 1] ?? null)
}

function valuesAfter(argv: readonly string[], flag: string): string[] {
  return argv.flatMap((value, index) => (value === flag && argv[index + 1] ? [argv[index + 1] ?? ""] : []))
}

function repoRoot(argv: readonly string[]): string {
  const explicit = valueAfter(argv, "--root")
  const start = explicit ? resolve(explicit) : process.cwd()
  const top = topLevel(start)
  if (top === null) throw new Error(`${start} is not inside a git checkout`)
  return resolve(top)
}

function required(argv: readonly string[], flag: string): string {
  const value = valueAfter(argv, flag)
  if (value === null) throw new Error(`${flag} is required\n${USAGE}`)
  return value
}

function secretTarget(argv: readonly string[]): SecretScanTarget {
  if (argv.includes("--staged")) return { kind: "staged" }
  const range = valueAfter(argv, "--range")
  if (range !== null) return { kind: "range", range }
  return { kind: "dir", path: resolve(required(argv, "--dir")) }
}

function secretLabel(argv: readonly string[]): string {
  const range = valueAfter(argv, "--range")
  return range === null ? "the requested target" : `range ${range}`
}

async function bootstrap(argv: readonly string[]): Promise<number> {
  const root = repoRoot(argv)
  const lock = loadToolsLock(root)
  const named = valuesAfter(argv, "--tool")
  const tools = argv.includes("--all") ? Object.keys(lock.tools) : named.length > 0 ? named : hookTools(lock)
  const results = await bootstrapTools(lock, { cacheRoot: defaultCacheRoot(), tools })
  for (const result of results) writeOut(`${result.status.padEnd(9)} ${result.tool} -> ${result.path}`)
  return 0
}

function trufflehogReport(argv: readonly string[]): number {
  const findings = readTruffleHogReport(resolve(required(argv, "--input")), valueAfter(argv, "--strip-prefix"))
  const label = valueAfter(argv, "--label") ?? "TruffleHog"
  return reportSecretPolicy(label, findings, stepSummarySink(process.env, writeOut))
}

async function run(mode: string, argv: readonly string[]): Promise<number> {
  if (mode === "setup") return setupMain(argv)
  if (mode === "bootstrap") return bootstrap(argv)
  if (mode === "trufflehog-report") return trufflehogReport(argv)
  const workspace = loadWorkspace(repoRoot(argv))
  switch (mode) {
    case "pre-commit":
    case "pre-merge-commit":
      return preCommit(workspace, process.env)
    case "commit-msg":
      return commitMsg(workspace, resolve(argv[0] ?? required(argv, "<message-file>")), process.env)
    case "pre-push":
      return prePush(workspace, await Bun.stdin.text(), process.env)
    case "ci-diff":
      return ciDiff(workspace, {
        base: required(argv, "--base"),
        head: required(argv, "--head"),
        perCommit: argv.includes("--per-commit"),
      })
    case "ci-repo":
      return ciRepo(workspace, {
        rev: argv.includes("--index") ? INDEX_REV : (valueAfter(argv, "--rev") ?? "HEAD"),
        writeBaseline: argv.includes("--write-baseline"),
        tighten: argv.includes("--tighten"),
        strict: argv.includes("--strict"),
      })
    case "secrets":
      if (argv.includes("--tree")) {
        return secretsTree(workspace, {
          rev: valueAfter(argv, "--tree") ?? "HEAD",
          writeBaseline: argv.includes("--write-baseline"),
          ci: argv.includes("--ci"),
        })
      }
      return secretStep(workspace, secretTarget(argv), secretLabel(argv), argv.includes("--ci") ? "ci" : "strict")
        ? 0
        : 1
    case "doctor":
      return doctor(workspace)
    default:
      writeErr(USAGE)
      return 2
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const [mode = "", ...rest] = argv
  try {
    return await run(mode, rest)
  } catch (error) {
    writeErr(`repo-guard: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
