import { createHash } from "node:crypto"
import type { AnalyzedFile } from "../analysis"
import { CONFIG_FILE } from "../config"
import type { Finding } from "../types"
import { finding, regexFindings, type FileRule, type RuleContext } from "./rule"

const DOMAIN_TOKEN = /(?<![\w-])[a-z0-9-]+(?:\.[a-z0-9-]+)+(?![\w-])/gi

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function domainSuffixes(token: string): string[] {
  const labels = token.toLowerCase().split(".")
  return labels.slice(0, -1).map((_, index) => labels.slice(index).join("."))
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

export function flaggedDomainIn(token: string, flaggedSha256: ReadonlySet<string>): string | null {
  return domainSuffixes(token).find((suffix) => flaggedSha256.has(sha256Hex(suffix))) ?? null
}

export const ownedDomains: FileRule = {
  id: "owned-domains",
  communityOnly: false,
  needsText: true,
  check: (file: AnalyzedFile, context: RuleContext) => {
    if (file.path === CONFIG_FILE) return []
    const flagged = new Set(context.config.ownedDomains.flaggedSha256)
    return regexFindings("owned-domains", file, DOMAIN_TOKEN, (match) =>
      flaggedDomainIn(match[0], flagged) === null
        ? null
        : `${match[0]} names a retired or non-canonical domain; public files may name only the support address`,
    )
  },
}

const OPEN_SOURCE = /\bopen[- ]sourced?\b/gi
const NEGATED = /\b(?:not|never|isn't|is not|nor)\s+(?:an?\s+|fully\s+|truly\s+)?open[- ]source/i
const TOKEN_QUOTES = new Set(['"', "'", "`", "[", "]"])

function isIdentifierToken(line: string, index: number, length: number): boolean {
  return TOKEN_QUOTES.has(line[index - 1] ?? "") && TOKEN_QUOTES.has(line[index + length] ?? "")
}

function describesProduct(line: string, allowContext: readonly string[]): boolean {
  const lower = line.toLowerCase()
  if (NEGATED.test(line) || allowContext.some((term) => lower.includes(term))) return false
  return [...line.matchAll(OPEN_SOURCE)].some((match) => !isIdentifierToken(line, match.index ?? 0, match[0].length))
}

export function openSourceFindings(file: AnalyzedFile, allowContext: readonly string[]): Finding[] {
  const lowered = allowContext.map((term) => term.toLowerCase())
  return file.lines().flatMap((line, index) =>
    describesProduct(line, lowered)
      ? [
          finding("open-source", file, {
            line: index + 1,
            message: "Ellmgate is fair-code under the Ellmgate Fair-Code License, never open source",
            match: line.trim(),
          }),
        ]
      : [],
  )
}

export const openSource: FileRule = {
  id: "open-source",
  communityOnly: true,
  needsText: true,
  check: (file: AnalyzedFile, context: RuleContext) =>
    file.path === CONFIG_FILE ? [] : openSourceFindings(file, context.config.openSource.allowContext),
}

export const brandHex: FileRule = {
  id: "brand-hex",
  communityOnly: false,
  needsText: true,
  check: (file: AnalyzedFile, context: RuleContext) => {
    const banned = context.config.brandHex.banned
    if (banned.length === 0) return []
    const pattern = new RegExp(`(?:${banned.map(escapeRegex).join("|")})(?![0-9a-f])`, "gi")
    return regexFindings(
      "brand-hex",
      file,
      pattern,
      (match) => `legacy brand colour ${match[0].toLowerCase()}; reference a semantic token instead`,
    )
  },
}

export function reviewedLineKey(path: string, line: string): string {
  return `${createHash("sha256").update(line.trim(), "utf8").digest("hex")} ${path}`
}

export const privateDenylist: FileRule = {
  id: "private-denylist",
  communityOnly: true,
  needsText: true,
  check: (file: AnalyzedFile, context: RuleContext) => {
    const denylist = context.denylist
    if (denylist === null) return []
    if (denylist.skipPrefixes.some((prefix) => file.path === prefix || file.path.startsWith(prefix))) return []
    return file.lines().flatMap((line, index) =>
      denylist.patterns.flatMap((pattern, patternIndex) =>
        pattern.test(line) && !denylist.reviewedLines.has(reviewedLineKey(file.path, line))
          ? [
              finding("private-denylist", file, {
                line: index + 1,
                message: `matches private denylist entry #${patternIndex + 1}`,
                match: `${patternIndex}`,
                redact: true,
              }),
            ]
          : [],
      ),
    )
  },
}
