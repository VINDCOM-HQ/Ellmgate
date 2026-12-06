import { checkCommitMessage } from "../commit-msg"
import { commitMessage, isMergeCommit, parentOf } from "../git"
import { scanWith } from "../scan"
import { rangeScanSet } from "../sources"
import type { Finding, RuleId } from "../types"
import type { Workspace } from "../workspace"

export type CommitReport = { readonly commit: string; readonly findings: readonly Finding[] }

export function scanCommit(
  root: string,
  workspace: Workspace,
  commit: string,
  skip: ReadonlySet<RuleId>,
): CommitReport {
  const set = rangeScanSet(root, parentOf(root, commit), commit)
  const files = scanWith(workspace, set, "diff", skip).findings
  const message =
    skip.has("commit-msg") || isMergeCommit(root, commit)
      ? []
      : checkCommitMessage(commitMessage(root, commit), workspace.config)
  return { commit, findings: [...files, ...message] }
}

export function scanCommits(
  root: string,
  workspace: Workspace,
  commits: readonly string[],
  skip: ReadonlySet<RuleId>,
): CommitReport[] {
  return commits.map((commit) => scanCommit(root, workspace, commit, skip))
}
