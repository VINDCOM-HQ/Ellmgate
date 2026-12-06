import type { AnalyzedFile } from "../analysis"
import type { GuardConfig } from "../config"
import { truncate } from "../output"
import type { EditionView } from "./editions"
import type { FileRuleId, Finding } from "../types"

export type PrivateDenylist = {
  readonly patterns: readonly RegExp[]
  readonly skipPrefixes: readonly string[]
  readonly reviewedLines: ReadonlySet<string>
}

export type RuleContext = {
  readonly config: GuardConfig
  readonly editions: EditionView | null
  readonly denylist: PrivateDenylist | null
}

export type FileRule = {
  readonly id: FileRuleId
  readonly communityOnly: boolean
  readonly needsText: boolean
  readonly check: (file: AnalyzedFile, context: RuleContext) => readonly Finding[]
}

export type FindingInput = {
  readonly line: number
  readonly message: string
  readonly match: string
  readonly redact?: boolean
}

export function finding(rule: FileRuleId, file: AnalyzedFile, input: FindingInput): Finding {
  return {
    rule,
    path: file.path,
    line: input.line,
    message: input.message,
    match: input.match,
    display: input.redact ? "" : truncate(input.match, 100),
  }
}

export function regexFindings(
  rule: FileRuleId,
  file: AnalyzedFile,
  pattern: RegExp,
  message: (match: RegExpMatchArray) => string | null,
): Finding[] {
  const global = pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`)
  return [...file.text.matchAll(global)].flatMap((match) => {
    const text = message(match)
    if (text === null) return []
    return [finding(rule, file, { line: file.lineOf(match.index ?? 0), message: text, match: match[0] })]
  })
}
