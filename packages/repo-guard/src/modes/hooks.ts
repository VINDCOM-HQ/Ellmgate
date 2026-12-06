import { readFileSync, writeFileSync } from "node:fs"
import { checkCommitMessage, withSkipTrailer } from "../commit-msg"
import { commitsNotOnRemotes, hasCommit } from "../git"
import { writeErr, writeOut } from "../output"
import { printFindings, printFixHint } from "../report"
import { parseSkip, scanWith } from "../scan"
import { stagedScanSet } from "../sources"
import type { Finding, RuleId } from "../types"
import type { Workspace } from "../workspace"
import { scanCommits } from "./commits"
import { controlsStep } from "./controls-step"
import { secretStep } from "./secrets-step"
import { bunVersionProblem, runAffectedTypecheck } from "./toolchain"

type Env = Readonly<Record<string, string | undefined>>

function announceSkip(skip: ReadonlySet<RuleId>): void {
  if (skip.size === 0) return
  writeErr(`GUARD_SKIP is set: skipping ${[...skip].join(", ")} locally. CI still enforces every rule.`)
}

function finish(findings: readonly Finding[], secretsOk: boolean, title: string): number {
  printFindings(title, findings)
  if (findings.length > 0) printFixHint()
  return findings.length === 0 && secretsOk ? 0 : 1
}

export function preCommit(workspace: Workspace, env: Env): number {
  const skip = parseSkip(env.GUARD_SKIP)
  announceSkip(skip)
  const set = stagedScanSet(workspace.root)
  const result = scanWith(workspace, set, "diff", skip)
  const secretsOk = skip.has("secrets") || secretStep(workspace, { kind: "staged" }, "the staged changes")
  const code = finish(result.findings, secretsOk, "repo-guard pre-commit findings")
  if (code !== 0) return code
  writeOut(`repo-guard: ${set.files.length} staged file(s) passed`)
  return controlsStep(workspace.root, skip) ? 0 : 1
}

export function commitMsg(workspace: Workspace, messageFile: string, env: Env): number {
  const skip = parseSkip(env.GUARD_SKIP)
  const raw = readFileSync(messageFile, "utf8")
  const findings = skip.has("commit-msg") ? [] : checkCommitMessage(raw, workspace.config)
  const secretsOk = skip.has("secrets") || secretStep(workspace, { kind: "stdin", text: raw }, "the commit message")
  if (skip.size > 0) writeFileSync(messageFile, withSkipTrailer(raw, [...skip]))
  return finish(findings, secretsOk, "repo-guard commit-msg findings")
}

const ZERO_SHA = /^0+$/

export type PushUpdate = { readonly localSha: string; readonly remoteSha: string }

export function parsePushUpdates(stdin: string): PushUpdate[] {
  return stdin
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 4)
    .map(([, localSha = "", , remoteSha = ""]) => ({ localSha, remoteSha }))
    .filter((update) => !ZERO_SHA.test(update.localSha))
}

export function pushCommits(root: string, update: PushUpdate): string[] {
  if (ZERO_SHA.test(update.remoteSha) || !hasCommit(root, update.remoteSha)) {
    return commitsNotOnRemotes(root, update.localSha)
  }
  return commitsNotOnRemotes(root, update.localSha, [update.remoteSha])
}

function pushRange(root: string, update: PushUpdate): string {
  if (ZERO_SHA.test(update.remoteSha) || !hasCommit(root, update.remoteSha)) {
    return `${update.localSha} --not --remotes`
  }
  return `${update.localSha} ^${update.remoteSha} --not --remotes`
}

export function prePush(workspace: Workspace, stdin: string, env: Env): number {
  const root = workspace.root
  const versionProblem = bunVersionProblem(root)
  if (versionProblem !== null) writeErr(versionProblem)
  const skip = parseSkip(env.GUARD_SKIP)
  announceSkip(skip)
  const updates = parsePushUpdates(stdin)
  const reports = updates.flatMap((update) => scanCommits(root, workspace, pushCommits(root, update), skip))
  const failing = reports.filter((report) => report.findings.length > 0)
  for (const report of failing) {
    printFindings(
      `commit ${report.commit.slice(0, 12)} would have been rejected by the pre-commit hook`,
      report.findings,
    )
  }
  const secretsOk =
    skip.has("secrets") ||
    updates.every((update) =>
      secretStep(workspace, { kind: "range", range: pushRange(root, update) }, "the pushed commits"),
    )
  const typecheckOk = env.GUARD_PREPUSH_TYPECHECK === "1" ? runAffectedTypecheck(root) : true
  if (failing.length > 0) printFixHint()
  const ok = failing.length === 0 && secretsOk && typecheckOk && versionProblem === null
  if (ok) writeOut(`repo-guard: ${reports.length} commit(s) to push passed`)
  return ok ? 0 : 1
}
