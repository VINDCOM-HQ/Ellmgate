import type { AnalyzedFile } from "../analysis"
import { maskedRust } from "../lex/rust-lexer"
import type { Finding } from "../types"
import { finding, type FileRule } from "./rule"
import { isTestOnlyCfgText } from "./rust-cfg"

type Range = { readonly start: number; readonly end: number }

const CFG_ATTRIBUTE = /#\s*(!?)\s*\[\s*cfg\s*\(/g
const OUTER_ATTRIBUTE = /^\s*#\s*\[/

const BANNED: readonly { readonly pattern: RegExp; readonly message: string }[] = [
  { pattern: /#\s*!?\s*\[\s*(?:allow|expect)\s*\(/g, message: "lint suppression attribute; fix the lint instead" },
  {
    pattern: /#\s*!?\s*\[\s*cfg_attr\s*\([^\]]*\b(?:allow|expect)\s*\(/g,
    message: "conditional lint suppression attribute; fix the lint instead",
  },
  { pattern: /\.\s*unwrap\s*\(\s*\)/g, message: ".unwrap() outside tests; propagate the error with ?" },
  { pattern: /\.\s*expect\s*\(/g, message: ".expect( outside tests; propagate the error with ?" },
  { pattern: /\bpanic\s*!/g, message: "panic! outside tests" },
  { pattern: /\btodo\s*!/g, message: "todo! outside tests" },
  { pattern: /\bdbg\s*!/g, message: "dbg! outside tests" },
  { pattern: /\bunsafe\b/g, message: "unsafe needs a reviewed allowlist entry" },
]

function closingDelimiter(masked: string, open: number, openChar: string, closeChar: string): number {
  let depth = 0
  for (let index = open; index < masked.length; index += 1) {
    const char = masked[index]
    if (char === openChar) depth += 1
    if (char === closeChar) {
      depth -= 1
      if (depth === 0) return index + 1
    }
  }
  return masked.length
}

function skipAttributes(masked: string, from: number): number {
  let cursor = from
  while (OUTER_ATTRIBUTE.test(masked.slice(cursor, cursor + 200))) {
    const open = masked.indexOf("[", cursor)
    cursor = closingDelimiter(masked, open, "[", "]")
  }
  return cursor
}

function itemEnd(masked: string, from: number): number {
  let depth = 0
  for (let index = from; index < masked.length; index += 1) {
    const char = masked[index]
    if (char === "(" || char === "[") depth += 1
    if (char === ")" || char === "]") depth -= 1
    if (depth === 0 && char === ";") return index + 1
    if (depth === 0 && char === "{") return closingDelimiter(masked, index, "{", "}")
  }
  return masked.length
}

function cfgTestRegion(masked: string, source: string, match: RegExpMatchArray): Range | null {
  const start = match.index ?? 0
  const open = start + match[0].length - 1
  const close = closingDelimiter(masked, open, "(", ")")
  if (!isTestOnlyCfgText(source.slice(open + 1, close - 1))) return null
  if (match[1] === "!") return { start, end: masked.length }
  const attributeEnd = closingDelimiter(masked, masked.indexOf("[", start), "[", "]")
  return { start, end: itemEnd(masked, skipAttributes(masked, attributeEnd)) }
}

export function testRegions(masked: string, source: string = masked): Range[] {
  return [...masked.matchAll(CFG_ATTRIBUTE)].flatMap((match) => {
    const region = cfgTestRegion(masked, source, match)
    return region === null ? [] : [region]
  })
}

function inRegions(offset: number, regions: readonly Range[]): boolean {
  return regions.some((region) => offset >= region.start && offset < region.end)
}

export function bannedRustFindings(file: AnalyzedFile): Finding[] {
  const lex = file.rust()
  if (lex === null) return []
  const masked = maskedRust(file.text, lex)
  const regions = testRegions(masked, file.text)
  return BANNED.flatMap(({ pattern, message }) =>
    [...masked.matchAll(pattern)]
      .filter((match) => !inRegions(match.index ?? 0, regions))
      .map((match) =>
        finding("banned-rust", file, {
          line: file.lineOf(match.index ?? 0),
          message,
          match: (file.lines()[file.lineOf(match.index ?? 0) - 1] ?? "").trim(),
        }),
      ),
  ).sort((left, right) => left.line - right.line)
}

export const bannedRust: FileRule = {
  id: "banned-rust",
  communityOnly: false,
  needsText: true,
  check: (file) => (file.language === "rust" && !file.isTest ? bannedRustFindings(file) : []),
}
