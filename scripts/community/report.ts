import { writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ScanFinding } from "./static-scan"
import type { StepResult } from "./steps"

const NEWLINE = "\n"

function formatFinding(finding: ScanFinding): string {
  return `${finding.file}:${finding.line} [${finding.kind}] ${finding.match} :: ${finding.text}`
}

function countsByFile(findings: readonly ScanFinding[]): string {
  const counts = findings.reduce<Record<string, number>>(
    (acc, finding) => ({ ...acc, [finding.file]: (acc[finding.file] ?? 0) + 1 }),
    {},
  )
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([file, count]) => `${count}  ${file}`)
    .join(NEWLINE)
}

export function staticScanResult(
  findings: readonly ScanFinding[],
  durationMs: number,
  logDir: string | null,
): StepResult {
  const logFile = logDir && findings.length > 0 ? join(logDir, "static-scan.txt") : null
  if (logFile) writeFileSync(logFile, `${findings.map(formatFinding).join(NEWLINE)}${NEWLINE}`)
  return {
    name: "static scan for Enterprise specifiers and paths",
    ok: findings.length === 0,
    skipped: false,
    durationMs,
    detail: findings.length === 0 ? "" : `${findings.length} finding(s) by file${NEWLINE}${countsByFile(findings)}`,
    logFile,
  }
}

export function printResult(result: StepResult): void {
  const status = result.skipped ? "SKIP" : result.ok ? "PASS" : "FAIL"
  const seconds = (result.durationMs / 1000).toFixed(1)
  process.stdout.write(`[${status}] ${result.name} (${seconds}s)${NEWLINE}`)
  if ((!result.ok || result.skipped) && result.detail)
    process.stdout.write(`${result.detail.replace(/^/gm, "    ")}${NEWLINE}`)
  if (result.logFile && !result.ok) process.stdout.write(`    log: ${result.logFile}${NEWLINE}`)
}

export function writeSummary(logDir: string, results: readonly StepResult[]): string {
  const path = join(logDir, "summary.json")
  writeFileSync(path, `${JSON.stringify(results, null, 2)}${NEWLINE}`)
  return path
}
