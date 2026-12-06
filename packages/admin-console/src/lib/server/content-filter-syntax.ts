import { RE2JS, RE2JSSyntaxException } from "re2js"

export const UNSUPPORTED_SYNTAX_MESSAGE =
  "lookahead/lookbehind and backreferences are not supported; rewrite the rule without them"

const JS_WHITESPACE = String.raw`\t\n\x{0B}\f\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}`
const UNSUPPORTED_PREFIXES = ["(?=", "(?!", "(?<=", "(?<!"] as const
const BACKREFERENCE = /^\\(?:[1-9]|k)/
const FOUR_HEX = "[0-9a-fA-F]{4}"
const BRACED_HEX = String.raw`\{([0-9a-fA-F]{1,6})\}`

interface Translated {
  readonly text: string
  readonly next: number
}

export type PatternCompilation =
  | { readonly ok: true; readonly regex: RE2JS }
  | { readonly ok: false; readonly problem: string }

function hexAt(pattern: string, at: number, source: string): RegExpExecArray | null {
  const sticky = new RegExp(source, "y")
  sticky.lastIndex = at
  return sticky.exec(pattern)
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function surrogatePairAt(pattern: string, at: number, high: number): Translated | null {
  if (pattern.slice(at, at + 2) !== "\\u") return null
  const low = hexAt(pattern, at + 2, FOUR_HEX)
  if (!low) return null
  const lowCode = Number.parseInt(low[0], 16)
  if (!isLowSurrogate(lowCode)) return null
  const codePoint = (high - 0xd800) * 0x400 + (lowCode - 0xdc00) + 0x10000
  return { text: `\\x{${codePoint.toString(16)}}`, next: at + 6 }
}

function unicodeEscape(pattern: string, at: number): Translated {
  const braced = hexAt(pattern, at, BRACED_HEX)
  if (braced) return { text: `\\x{${braced[1]}}`, next: at + braced[0].length }
  const short = hexAt(pattern, at, FOUR_HEX)
  if (!short) return { text: "\\u", next: at }
  const code = Number.parseInt(short[0], 16)
  const pair = isHighSurrogate(code) ? surrogatePairAt(pattern, at + 4, code) : null
  return pair ?? { text: `\\x{${short[0]}}`, next: at + 4 }
}

function translateEscape(pattern: string, at: number, inClass: boolean): Translated {
  const escaped = pattern[at]
  if (escaped === "u") return unicodeEscape(pattern, at + 1)
  if (escaped === "s") return { text: inClass ? JS_WHITESPACE : `[${JS_WHITESPACE}]`, next: at + 1 }
  if (escaped === "S" && !inClass) return { text: `[^${JS_WHITESPACE}]`, next: at + 1 }
  return { text: `\\${escaped}`, next: at + 1 }
}

export function toRe2Syntax(pattern: string): string {
  const parts: string[] = []
  let inClass = false
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index]
    if (char === "\\" && index + 1 < pattern.length) {
      const translated = translateEscape(pattern, index + 1, inClass)
      parts.push(translated.text)
      index = translated.next
      continue
    }
    if (char === "[" && !inClass) inClass = true
    else if (char === "]" && inClass) inClass = false
    parts.push(char ?? "")
    index += 1
  }
  return parts.join("")
}

function describeCompileError(error: unknown): string {
  if (!(error instanceof RE2JSSyntaxException)) return "the pattern is too complex to run"
  const fragment = error.getPattern() ?? ""
  const unsupported = UNSUPPORTED_PREFIXES.some((prefix) => fragment.startsWith(prefix)) || BACKREFERENCE.test(fragment)
  if (unsupported) return UNSUPPORTED_SYNTAX_MESSAGE
  return `the pattern is not a valid regular expression (${error.getDescription()})`
}

export function compileContentFilterPattern(pattern: string): PatternCompilation {
  try {
    return { ok: true, regex: RE2JS.compile(toRe2Syntax(pattern), RE2JS.CASE_INSENSITIVE) }
  } catch (error) {
    return { ok: false, problem: describeCompileError(error) }
  }
}
