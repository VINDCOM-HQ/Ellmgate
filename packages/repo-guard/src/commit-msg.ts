import type { GuardConfig } from "./config"
import { piiTextHits } from "./rules/pii"
import type { Finding } from "./types"

export const SKIP_TRAILER = "Guard-Skipped"

const PASSTHROUGH_SUBJECTS = [
  /^Merge (?:branch|pull request|remote-tracking branch|tag|commit) /,
  /^Revert "/,
  /^(?:fixup|squash|amend)! /,
]

export function cleanMessage(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("#"))
    .join("\n")
    .trim()
}

function subjectPattern(types: readonly string[]): RegExp {
  return new RegExp(`^(?:${types.join("|")})(?:\\([a-z0-9._/-]+\\))?!?: \\S`)
}

function messageFinding(line: number, message: string): Finding {
  return { rule: "commit-msg", path: "<commit message>", line, message, match: "", display: "" }
}

export function checkSubject(message: string, config: GuardConfig): Finding[] {
  const subject = message.split("\n")[0] ?? ""
  if (subject.length === 0) return [messageFinding(1, "the commit message is empty")]
  if (PASSTHROUGH_SUBJECTS.some((pattern) => pattern.test(subject))) return []
  const problems = [
    ...(subjectPattern(config.commitMsg.types).test(subject)
      ? []
      : [`the subject must be "<type>: <description>" with type one of ${config.commitMsg.types.join(", ")}`]),
    ...(subject.length > config.commitMsg.maxSubjectLength
      ? [`the subject is ${subject.length} characters; keep it under ${config.commitMsg.maxSubjectLength}`]
      : []),
  ]
  return problems.map((problem) => messageFinding(1, problem))
}

export function checkMessagePii(message: string, config: GuardConfig): Finding[] {
  return piiTextHits(message, config).map((hit) => ({
    rule: "commit-msg",
    path: "<commit message>",
    line: message.slice(0, hit.index).split("\n").length,
    message: `${hit.message} in the commit message`,
    match: hit.value,
    display: "",
  }))
}

export function checkCommitMessage(raw: string, config: GuardConfig): Finding[] {
  const message = cleanMessage(raw)
  return [...checkSubject(message, config), ...checkMessagePii(message, config)]
}

export function withSkipTrailer(raw: string, skipped: readonly string[]): string {
  if (skipped.length === 0) return raw
  const trailer = `${SKIP_TRAILER}: ${[...skipped].sort().join(", ")}`
  if (raw.includes(trailer)) return raw
  const body = raw.replace(/\s+$/, "")
  const lastParagraph = body.split(/\n\s*\n/).at(-1) ?? ""
  const endsWithTrailers = /^[A-Za-z-]+: .+$/m.test(lastParagraph) && body.includes("\n\n")
  return `${body}${endsWithTrailers ? "\n" : "\n\n"}${trailer}\n`
}
