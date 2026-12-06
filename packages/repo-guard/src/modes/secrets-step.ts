import { join } from "node:path"
import { writeErr, writeOut } from "../output"
import {
  MESSAGE_FILE,
  expectedGitleaks,
  runSecretScan,
  ScannerUnavailableError,
  type SecretHit,
  type SecretScanTarget,
} from "../secrets"
import { loadSecretsBaseline, newFingerprints, type SecretFingerprint } from "../secrets-baseline"
import { reportSecretPolicy, stepSummarySink, type PolicyFinding } from "../secret-policy"
import { defaultCacheRoot, loadToolsLock } from "../tools-lock"
import { PUBLIC_BASELINE_DIR, type Workspace } from "../workspace"

function knownFingerprints(workspace: Workspace): SecretFingerprint[] {
  const privateDir = workspace.overlay?.baselineDir
  return [
    ...loadSecretsBaseline(join(workspace.root, PUBLIC_BASELINE_DIR)),
    ...(privateDir ? loadSecretsBaseline(join(workspace.root, privateDir)) : []),
  ]
}

export type SecretStepMode = "strict" | "ci"

export function gitleaksPolicyFindings(hits: readonly SecretHit[]): PolicyFinding[] {
  return hits.map((hit) => ({
    scanner: "gitleaks",
    detector: hit.rule,
    file: hit.file,
    line: hit.line,
    verified: false,
    commit: hit.commit,
  }))
}

export const BASELINE_HINT =
  "Remove a real secret and rotate it; a synthetic test value belongs in the hashed baseline (bun run guard secrets --tree :index --write-baseline) and needs a code-owner review."

export function reportGitleaksInCi(label: string, fresh: readonly SecretHit[]): number {
  const code = reportSecretPolicy(label, gitleaksPolicyFindings(fresh), stepSummarySink(process.env, writeOut))
  if (code !== 0) writeErr(`[secrets] ${BASELINE_HINT}`)
  return code
}

export function secretStep(
  workspace: Workspace,
  target: SecretScanTarget,
  label: string,
  mode: SecretStepMode = "strict",
): boolean {
  try {
    const binary = expectedGitleaks(loadToolsLock(workspace.root), defaultCacheRoot())
    const { hits } = runSecretScan(binary, target, {
      repoRoot: workspace.root,
      configPath: workspace.config.secrets.gitleaksConfig,
    })
    const fresh = newFingerprints(hits, knownFingerprints(workspace))
    if (mode === "ci") return reportGitleaksInCi(`gitleaks, ${label}`, fresh) === 0
    for (const hit of fresh) {
      const where = hit.file === MESSAGE_FILE ? hit.file : `${hit.file}:${hit.line}`
      writeErr(`  ${where}  [secrets] gitleaks ${hit.rule}: possible secret (value not shown)`)
    }
    if (fresh.length === 0) return true
    writeErr(
      `[secrets] gitleaks found ${fresh.length} possible secret(s) in ${label}. Remove them; synthetic test values belong in the hashed baseline (bun run guard secrets --tree :index --write-baseline) and need a code-owner review.`,
    )
    return false
  } catch (error) {
    writeErr(`[secrets] ${error instanceof Error ? error.message : String(error)}`)
    if (!(error instanceof ScannerUnavailableError)) {
      writeErr("[secrets] the secret scan could not run; the guard fails closed.")
    }
    return false
  }
}
