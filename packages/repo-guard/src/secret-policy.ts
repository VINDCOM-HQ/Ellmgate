import { appendFileSync } from "node:fs"
import { isTestFile } from "./test-files"

export const SECRET_POLICY_DECISION = "owner decision, 2026-12-06"
export const SUMMARY_ROW_LIMIT = 500

export type SecretScanner = "gitleaks" | "trufflehog"

export type PolicyFinding = {
  readonly scanner: SecretScanner
  readonly detector: string
  readonly file: string
  readonly line: number | null
  readonly verified: boolean
  readonly commit: string | null
}

export type PolicyOutcome = {
  readonly failing: readonly PolicyFinding[]
  readonly reported: readonly PolicyFinding[]
}

export type PolicySink = {
  readonly out: (text: string) => void
  readonly summaryPath: string | null
}

export function failsPolicy(finding: PolicyFinding): boolean {
  return finding.verified || !isTestFile(finding.file)
}

export function applySecretPolicy(findings: readonly PolicyFinding[]): PolicyOutcome {
  return {
    failing: findings.filter(failsPolicy),
    reported: findings.filter((finding) => !failsPolicy(finding)),
  }
}

function escapeData(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")
}

function escapeProperty(value: string): string {
  return escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C")
}

function verdict(finding: PolicyFinding): string {
  if (finding.verified) return "verified secret: fails in every file"
  if (failsPolicy(finding)) return "unverified finding in real code: fails"
  return "unverified finding in a test file: reported only"
}

function shortCommit(commit: string | null): string | null {
  return commit !== null && /^[0-9a-f]{12,64}$/.test(commit) ? commit.slice(0, 12) : null
}

function annotationMessage(finding: PolicyFinding): string {
  const commit = shortCommit(finding.commit)
  const where = commit === null ? "" : ` in commit ${commit}`
  return `${finding.scanner} ${finding.detector}${where}: ${verdict(finding)} (value not shown; ${SECRET_POLICY_DECISION})`
}

export function annotation(finding: PolicyFinding): string {
  const level = failsPolicy(finding) ? "error" : "warning"
  const line = finding.line !== null && finding.line > 0 ? `,line=${finding.line}` : ""
  const title = `${finding.scanner} ${finding.detector}`
  return `::${level} file=${escapeProperty(finding.file)}${line},title=${escapeProperty(title)}::${escapeData(annotationMessage(finding))}`
}

function cell(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replaceAll("`", "'")
    .replaceAll("|", "\\|")
}

function location(finding: PolicyFinding): string {
  return finding.line !== null && finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file
}

function tableRows(findings: readonly PolicyFinding[]): string[] {
  const shown = findings.slice(0, SUMMARY_ROW_LIMIT).map((finding) => {
    const status = finding.verified ? "verified" : "unverified"
    const commit = shortCommit(finding.commit) ?? ""
    return `| ${cell(finding.scanner)} | ${cell(finding.detector)} | ${status} | \`${cell(location(finding))}\` | ${commit} |`
  })
  const hidden = findings.length - shown.length
  return hidden > 0 ? [...shown, `| | | | ${hidden} more not shown | |`] : shown
}

function section(heading: string, findings: readonly PolicyFinding[]): string[] {
  if (findings.length === 0) return []
  return [
    `#### ${heading}`,
    "",
    "| Scanner | Detector | Status | Location | Commit |",
    "| --- | --- | --- | --- | --- |",
    ...tableRows(findings),
    "",
  ]
}

export function policySummary(label: string, outcome: PolicyOutcome): string {
  return [
    `### Secret scan: ${cell(label)}`,
    "",
    `${outcome.failing.length} finding(s) fail the job, ${outcome.reported.length} finding(s) in test files are reported only. Policy (${SECRET_POLICY_DECISION}): a verified secret fails in every file; an unverified or pattern-only finding fails in real code and is reported in test files. No value is shown.`,
    "",
    ...section("Failing", outcome.failing),
    ...section("Reported only (test files)", outcome.reported),
  ].join("\n")
}

export function stepSummarySink(env: NodeJS.ProcessEnv, out: (text: string) => void): PolicySink {
  const path = env.GITHUB_STEP_SUMMARY
  return { out, summaryPath: path !== undefined && path.length > 0 ? path : null }
}

export function reportSecretPolicy(label: string, findings: readonly PolicyFinding[], sink: PolicySink): number {
  const outcome = applySecretPolicy(findings)
  for (const finding of [...outcome.failing, ...outcome.reported]) sink.out(annotation(finding))
  if (sink.summaryPath !== null) appendFileSync(sink.summaryPath, `${policySummary(label, outcome)}\n`)
  sink.out(
    `secret policy (${label}): ${outcome.failing.length} failing, ${outcome.reported.length} reported only in test files`,
  )
  return outcome.failing.length === 0 ? 0 : 1
}
