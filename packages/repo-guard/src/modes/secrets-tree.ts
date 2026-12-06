import { join } from "node:path"
import { writeErr, writeOut } from "../output"
import { expectedGitleaks, type SecretHit } from "../secrets"
import {
  loadSecretsBaseline,
  newFingerprints,
  scanTreeHits,
  toFingerprint,
  writeSecretsBaseline,
  fingerprintKey,
} from "../secrets-baseline"
import { treeView } from "../sources"
import { defaultCacheRoot, loadToolsLock } from "../tools-lock"
import { PUBLIC_BASELINE_DIR, type Workspace } from "../workspace"
import { reportGitleaksInCi } from "./secrets-step"

export type SecretsTreeOptions = { readonly rev: string; readonly writeBaseline: boolean; readonly ci: boolean }

function reportFresh(fresh: readonly SecretHit[], options: SecretsTreeOptions): number {
  if (options.ci) return reportGitleaksInCi(`gitleaks, tree ${options.rev}`, fresh)
  for (const entry of fresh) {
    writeErr(`  ${entry.file}  [secrets] gitleaks ${entry.rule}: a value that is not in the hashed baseline`)
  }
  return fresh.length === 0 ? 0 : 1
}

export function secretsTree(workspace: Workspace, options: SecretsTreeOptions): number {
  const root = workspace.root
  const view = treeView(root, options.rev)
  const isCommunity = view.isCommunity
  const keep = workspace.scope === "all" ? () => true : isCommunity
  const binary = expectedGitleaks(loadToolsLock(root), defaultCacheRoot())
  const hits = scanTreeHits(binary, {
    repoRoot: root,
    entries: view.entries,
    configPath: workspace.config.secrets.gitleaksConfig,
    keep,
  })
  const observed = hits.map(toFingerprint)
  const publicDir = join(root, PUBLIC_BASELINE_DIR)
  const privateDir = workspace.overlay?.baselineDir ? join(root, workspace.overlay.baselineDir) : null
  if (options.writeBaseline) {
    writeSecretsBaseline(
      publicDir,
      observed.filter((entry) => isCommunity(entry.file)),
    )
    if (privateDir)
      writeSecretsBaseline(
        privateDir,
        observed.filter((entry) => !isCommunity(entry.file)),
      )
    writeOut(`repo-guard: recorded ${observed.length} hashed secret fingerprint(s)`)
    return 0
  }
  const baseline = [...loadSecretsBaseline(publicDir), ...(privateDir ? loadSecretsBaseline(privateDir) : [])]
  const fresh = newFingerprints(hits, baseline)
  const code = reportFresh(fresh, options)
  const seen = new Set(observed.map(fingerprintKey))
  const stale = baseline.filter((entry) => keep(entry.file) && !seen.has(fingerprintKey(entry)))
  if (stale.length > 0) writeErr(`  ${stale.length} hashed secret fingerprint(s) no longer match; lower the baseline`)
  writeOut(`repo-guard secrets: ${observed.length} finding(s), ${fresh.length} new, in ${workspace.scope} scope`)
  return code
}
