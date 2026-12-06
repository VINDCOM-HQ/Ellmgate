import { writeErr, writeOut } from "./output"
import type { Finding } from "./types"

function location(found: Finding): string {
  return found.line > 0 ? `${found.path}:${found.line}` : found.path
}

export function formatFinding(found: Finding): string {
  const detail = found.display.length > 0 ? `\n      ${found.display}` : ""
  return `  ${location(found)}  [${found.rule}] ${found.message}${detail}`
}

export function printFindings(title: string, findings: readonly Finding[]): void {
  if (findings.length === 0) return
  const sorted = [...findings].sort(
    (left, right) =>
      left.path.localeCompare(right.path) || left.line - right.line || left.rule.localeCompare(right.rule),
  )
  writeErr(`${title} (${findings.length})`)
  writeErr(sorted.map(formatFinding).join("\n"))
}

export function printFixHint(): void {
  writeErr(
    [
      "",
      "Fix the findings above. A false positive needs a reviewed entry in packages/repo-guard/allowlist/<rule>.json",
      "(reason of at least 15 characters, owner, added date, optional expiry).",
      "For an emergency only: GUARD_SKIP=<rule>[,<rule>] skips a rule locally; CI still enforces it.",
    ].join("\n"),
  )
}

export function printOk(text: string): void {
  writeOut(text)
}
