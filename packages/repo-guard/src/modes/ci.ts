import { expiredEntries, todayIso, type AllowEntry } from "../allowlist"
import { tightenCounts, writeBaselineDir, type Baselines } from "../baseline"
import type { EngineResult } from "../engine"
import { commitsInRange, git, resolveCommit } from "../git"
import { writeErr, writeOut } from "../output"
import { printFindings } from "../report"
import { scanWith } from "../scan"
import { rangeScanSet, treeScanSet, type ScanSet } from "../sources"
import type { FileRuleId } from "../types"
import { PUBLIC_BASELINE_DIR, type Workspace } from "../workspace"
import { scanCommits } from "./commits"
import { join } from "node:path"

export type CiDiffOptions = { readonly base: string; readonly head: string; readonly perCommit: boolean }

export function ciDiff(workspace: Workspace, options: CiDiffOptions): number {
  const root = workspace.root
  const base = resolveCommit(root, options.base)
  const head = resolveCommit(root, options.head)
  if (options.perCommit) {
    const commits = commitsInRange(root, base, head)
    const failing = scanCommits(root, workspace, commits, new Set()).filter((report) => report.findings.length > 0)
    for (const report of failing) {
      printFindings(
        `commit ${report.commit.slice(0, 12)} would have been rejected by the pre-commit hook (was --no-verify used?)`,
        report.findings,
      )
    }
    writeOut(`repo-guard ci-diff: ${commits.length} commit(s) checked, ${failing.length} failing`)
    return failing.length === 0 ? 0 : 1
  }
  const mergeBase = git(root, ["merge-base", base, head]).trim()
  const result = scanWith(workspace, rangeScanSet(root, mergeBase, head), "diff")
  printFindings("repo-guard ci-diff findings", result.findings)
  writeOut(`repo-guard ci-diff: ${result.scannedFiles} changed file(s) checked`)
  return result.findings.length === 0 ? 0 : 1
}

export type CiRepoOptions = {
  readonly rev: string
  readonly writeBaseline: boolean
  readonly tighten: boolean
  readonly strict: boolean
}

function staleAllowEntries(workspace: Workspace, result: EngineResult): AllowEntry[] {
  return workspace.allowEntries.filter(
    (entry) => workspace.config.compiled[entry.rule].enabled && !result.usedAllowEntries.has(entry.id),
  )
}

function staleBaselines(baselines: Baselines, result: EngineResult): string[] {
  return [...baselines.entries()].flatMap(([rule, counts]) =>
    [...counts.entries()].flatMap(([path, count]) => {
      const observed = result.counts.get(rule)?.get(path) ?? 0
      return observed < count ? [`${rule} ${path}: baseline ${count}, now ${observed}`] : []
    }),
  )
}

const PRIVATE_ONLY_RULES: ReadonlySet<FileRuleId> = new Set(["private-denylist"])

function splitCounts(
  counts: ReadonlyMap<FileRuleId, ReadonlyMap<string, number>>,
  keep: (rule: FileRuleId, path: string) => boolean,
): Map<FileRuleId, Map<string, number>> {
  return new Map(
    [...counts.entries()].map(([rule, perPath]) => [
      rule,
      new Map([...perPath.entries()].filter(([path]) => keep(rule, path))),
    ]),
  )
}

function persistBaselines(
  workspace: Workspace,
  set: ScanSet,
  counts: ReadonlyMap<FileRuleId, ReadonlyMap<string, number>>,
): void {
  const isPublic = (rule: FileRuleId, path: string) => set.isCommunity(path) && !PRIVATE_ONLY_RULES.has(rule)
  const written = writeBaselineDir(join(workspace.root, PUBLIC_BASELINE_DIR), splitCounts(counts, isPublic))
  const privateDir = workspace.overlay?.baselineDir
  const privateWritten = privateDir
    ? writeBaselineDir(
        join(workspace.root, privateDir),
        splitCounts(counts, (rule, path) => !isPublic(rule, path)),
      )
    : []
  writeOut(`repo-guard: wrote ${written.length + privateWritten.length} baseline file(s)`)
}

function reportHousekeeping(workspace: Workspace, result: EngineResult, strict: boolean): number {
  const expired = expiredEntries(workspace.allowEntries, todayIso())
  const stale = staleAllowEntries(workspace, result)
  const loose = staleBaselines(workspace.baselines, result)
  for (const entry of expired)
    writeErr(`  expired allowlist entry ${entry.id} (${entry.path}, expired ${entry.expires})`)
  for (const entry of stale) writeErr(`  stale allowlist entry ${entry.id} (${entry.path}) matches nothing; remove it`)
  if (loose.length > 0) {
    writeErr(`  ${loose.length} baseline count(s) can be lowered; run bun run guard:repo --tighten`)
    if (strict) for (const line of loose) writeErr(`    ${line}`)
  }
  return expired.length + stale.length + (strict ? loose.length : 0)
}

export function ciRepo(workspace: Workspace, options: CiRepoOptions): number {
  const set = treeScanSet(workspace.root, options.rev)
  const result = scanWith(workspace, set, "repo")
  if (options.writeBaseline) {
    persistBaselines(workspace, set, result.counts)
    return 0
  }
  if (options.tighten) {
    persistBaselines(workspace, set, tightenCounts(workspace.baselines, result.counts))
    return 0
  }
  printFindings("repo-guard ci-repo findings over the ratchet baseline", result.findings)
  const housekeeping = reportHousekeeping(workspace, result, options.strict)
  writeOut(`repo-guard ci-repo: ${result.scannedFiles} file(s) checked in ${workspace.scope} scope`)
  return result.findings.length === 0 && housekeeping === 0 ? 0 : 1
}
