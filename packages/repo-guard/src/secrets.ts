import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { createWorkDir, removeWorkDir } from "./work-dir"
import { sha256File } from "./bootstrap"
import { guardEnv } from "./git"
import { currentPlatform, toolBinaryPath, type Platform, type ToolsLock } from "./tools-lock"

export const GITLEAKS = "gitleaks"
export const BOOTSTRAP_HINT = "run: bun run guard:bootstrap"
export const MESSAGE_FILE = "<commit message>"

export type ScannerBinary = { readonly path: string; readonly sha256: string }

export class ScannerUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ScannerUnavailableError"
  }
}

export type SecretScanTarget =
  | { readonly kind: "staged" }
  | { readonly kind: "range"; readonly range: string }
  | { readonly kind: "dir"; readonly path: string }
  | { readonly kind: "stdin"; readonly text: string }

export type SecretHit = {
  readonly rule: string
  readonly file: string
  readonly line: number
  readonly sha256: string
  readonly commit: string | null
}

export type SecretScanResult = { readonly hits: readonly SecretHit[] }

const GitleaksFinding = z
  .object({
    RuleID: z.string(),
    File: z.string(),
    Secret: z.string(),
    StartLine: z.number().int(),
    Commit: z.string().optional(),
  })
  .passthrough()

export function expectedGitleaks(
  lock: ToolsLock,
  cacheRoot: string,
  platform: Platform | null = currentPlatform(),
): ScannerBinary {
  if (platform === null) {
    throw new ScannerUnavailableError(`gitleaks is not pinned for ${process.platform}-${process.arch}`)
  }
  const asset = lock.tools[GITLEAKS]?.platforms[platform]
  if (!asset?.binarySha256) {
    throw new ScannerUnavailableError(`tools.lock.json pins no gitleaks binary hash for ${platform}`)
  }
  return { path: toolBinaryPath(lock, GITLEAKS, platform, cacheRoot), sha256: asset.binarySha256 }
}

export function verifyScanner(binary: ScannerBinary): void {
  if (!existsSync(binary.path)) {
    throw new ScannerUnavailableError(`gitleaks is not installed at ${binary.path}; ${BOOTSTRAP_HINT}`)
  }
  const actual = sha256File(binary.path)
  if (actual !== binary.sha256) {
    throw new ScannerUnavailableError(
      `gitleaks at ${binary.path} does not match the pinned SHA-256 (got ${actual}); delete it and ${BOOTSTRAP_HINT}`,
    )
  }
}

const REPORT_FLAGS = ["--no-banner", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json"]

export function gitleaksArgs(target: SecretScanTarget, configPath: string, repoRoot: string, report: string): string[] {
  const common = [...REPORT_FLAGS, "--report-path", report, "--config", configPath]
  if (target.kind === "staged") return ["git", "--pre-commit", "--staged", ...common, repoRoot]
  if (target.kind === "range") return ["git", `--log-opts=${target.range}`, ...common, repoRoot]
  if (target.kind === "dir") return ["dir", ...common, "."]
  return ["stdin", ...common]
}

function normalisedFile(file: string, target: SecretScanTarget): string {
  if (target.kind === "stdin") return MESSAGE_FILE
  return file.replaceAll("\\", "/").replace(/^\.\//, "")
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex")
}

function readReport(report: string, target: SecretScanTarget): SecretHit[] {
  if (!existsSync(report)) throw new Error("gitleaks wrote no report; the guard fails closed")
  const findings = z.array(GitleaksFinding).parse(JSON.parse(readFileSync(report, "utf8")))
  return findings.map((found) => ({
    rule: found.RuleID,
    file: normalisedFile(found.File, target),
    line: found.StartLine,
    sha256: hashSecret(found.Secret),
    commit: found.Commit !== undefined && found.Commit.length > 0 ? found.Commit : null,
  }))
}

export function runSecretScan(
  binary: ScannerBinary,
  target: SecretScanTarget,
  options: { readonly repoRoot: string; readonly configPath: string },
): SecretScanResult {
  verifyScanner(binary)
  const scratch = createWorkDir("repo-guard-gitleaks")
  try {
    const report = join(scratch.path, "report.json")
    const args = gitleaksArgs(target, join(options.repoRoot, options.configPath), options.repoRoot, report)
    const result = spawnSync(binary.path, args, {
      cwd: target.kind === "dir" ? target.path : options.repoRoot,
      env: guardEnv(),
      input: target.kind === "stdin" ? target.text : undefined,
      stdio: ["pipe", "ignore", "pipe"],
      encoding: "utf8",
    })
    if (result.status !== 0) throw new Error("gitleaks failed to run; the guard fails closed")
    return { hits: readReport(report, target) }
  } finally {
    removeWorkDir(scratch)
  }
}
