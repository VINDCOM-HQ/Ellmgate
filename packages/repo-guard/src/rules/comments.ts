import type { AnalyzedFile } from "../analysis"
import type { Language } from "../language"
import { isDockerfileDirective } from "../lex/dockerfile-lexer"
import { isShebang, isYamlDirective } from "../lex/hash-directives"
import { isPowershellDirective } from "../lex/powershell-lexer"
import { isToolchainDirective, suppressionToken, type CommentSpan } from "../lex/span"
import { isSqlDirective } from "../lex/sql-lexer"
import type { FileRuleId, Finding } from "../types"
import { finding, type FileRule } from "./rule"

function describe(span: CommentSpan): string {
  const token = suppressionToken(span.text)
  return token === null
    ? "comment in source (house rule: no comments; only licence headers and toolchain directives)"
    : `suppression comment "${token}" (every suppression is banned; use a reviewed allowlist entry)`
}

type DirectiveCheck = (span: CommentSpan, source: string) => boolean

function commentFindings(rule: FileRuleId, file: AnalyzedFile, isDirective: DirectiveCheck): Finding[] {
  return (file.comments() ?? [])
    .filter((span) => !isDirective(span, file.text))
    .map((span) => finding(rule, file, { line: file.lineOf(span.start), message: describe(span), match: span.text }))
}

function commentRule(id: FileRuleId, language: Language, isDirective: DirectiveCheck): FileRule {
  return {
    id,
    communityOnly: false,
    needsText: true,
    check: (file) => (file.language === language ? commentFindings(id, file, isDirective) : []),
  }
}

const toolchainDirective: DirectiveCheck = (span) => isToolchainDirective(span.text)
const noDirective: DirectiveCheck = () => false

export const commentsTs = commentRule("comments-ts", "ts", toolchainDirective)
export const commentsSvelte = commentRule("comments-svelte", "svelte", toolchainDirective)
export const commentsRust = commentRule("comments-rust", "rust", noDirective)
export const commentsSql = commentRule("comments-sql", "sql", (span) => isSqlDirective(span.text))
export const commentsYaml = commentRule("comments-yaml", "yaml", isYamlDirective)
export const commentsShell = commentRule("comments-shell", "shell", isShebang)
export const commentsPowershell = commentRule("comments-powershell", "powershell", isPowershellDirective)
export const commentsToml = commentRule("comments-toml", "toml", noDirective)
export const commentsDockerfile = commentRule("comments-dockerfile", "dockerfile", isDockerfileDirective)
export const commentsRpmSpec = commentRule("comments-rpm-spec", "rpmspec", noDirective)

const LINE_COMMENT_LANGUAGES: ReadonlySet<Language> = new Set([
  "shell",
  "powershell",
  "yaml",
  "toml",
  "dockerfile",
  "rpmspec",
  "python",
  "css",
  "html",
])

const COMMENT_MARKER = /(?:^|\s)(?:#|\/\/|\/\*|<!--|--|;)/

function lineSuppressions(file: AnalyzedFile): Finding[] {
  return file.lines().flatMap((line, index) => {
    const token = suppressionToken(line)
    if (token === null) return []
    const at = line.toLowerCase().indexOf(token.toLowerCase())
    if (!COMMENT_MARKER.test(line.slice(0, at))) return []
    return [
      finding("suppressions", file, {
        line: index + 1,
        message: `suppression comment "${token}" (every suppression is banned; use a reviewed allowlist entry)`,
        match: line.trim(),
      }),
    ]
  })
}

function spanSuppressions(file: AnalyzedFile): Finding[] {
  return (file.comments() ?? []).flatMap((span) => {
    const token = suppressionToken(span.text)
    if (token === null) return []
    return [
      finding("suppressions", file, {
        line: file.lineOf(span.start),
        message: `suppression comment "${token}" (every suppression is banned; use a reviewed allowlist entry)`,
        match: span.text,
      }),
    ]
  })
}

export const suppressions: FileRule = {
  id: "suppressions",
  communityOnly: false,
  needsText: true,
  check: (file) => {
    if (LINE_COMMENT_LANGUAGES.has(file.language)) return lineSuppressions(file)
    return spanSuppressions(file)
  },
}
