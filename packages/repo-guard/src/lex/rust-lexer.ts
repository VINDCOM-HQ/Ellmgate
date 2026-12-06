import { spanOf, type CommentSpan } from "./span"

export type RustLex = {
  readonly comments: readonly CommentSpan[]
  readonly literals: readonly { readonly start: number; readonly end: number }[]
}

type Step = { readonly end: number; readonly kind: "comment" | "literal" | "code" }

const IDENT_CHAR = /[A-Za-z0-9_]/
const RAW_PREFIX = /^(?:br|cr|r)(#*)"/
const QUOTED_PREFIX = /^[bc]"/
const BACKSLASH = "\\"

function lineCommentEnd(src: string, start: number): number {
  const newline = src.indexOf("\n", start)
  return newline === -1 ? src.length : newline
}

function blockCommentEnd(src: string, start: number): number {
  let depth = 1
  let index = start + 2
  while (index < src.length && depth > 0) {
    const pair = src.slice(index, index + 2)
    if (pair === "/*") {
      depth += 1
      index += 2
    } else if (pair === "*/") {
      depth -= 1
      index += 2
    } else {
      index += 1
    }
  }
  return index
}

function quotedEnd(src: string, openQuote: number): number {
  let index = openQuote + 1
  while (index < src.length && src[index] !== '"') {
    index += src[index] === BACKSLASH ? 2 : 1
  }
  return Math.min(index + 1, src.length)
}

function rawEnd(src: string, start: number, prefixLength: number, hashes: string): number {
  const close = `"${hashes}`
  const found = src.indexOf(close, start + prefixLength)
  return found === -1 ? src.length : found + close.length
}

function charLiteralEnd(src: string, start: number): number | null {
  const next = src[start + 1]
  if (next === undefined || next === "\n") return null
  if (next === BACKSLASH) {
    const close = src.indexOf("'", start + 3)
    const limit = src.indexOf("\n", start)
    if (close === -1 || (limit !== -1 && close > limit)) return null
    return close + 1
  }
  const codePoint = src.codePointAt(start + 1) ?? 0
  const width = codePoint > 0xffff ? 2 : 1
  return src[start + 1 + width] === "'" ? start + 2 + width : null
}

function prefixedLiteral(src: string, index: number): Step | null {
  const head = src.slice(index, index + 260)
  const raw = RAW_PREFIX.exec(head)
  if (raw) return { end: rawEnd(src, index, raw[0].length, raw[1] ?? ""), kind: "literal" }
  if (QUOTED_PREFIX.test(head)) return { end: quotedEnd(src, index + 1), kind: "literal" }
  if (src[index] === "b" && src[index + 1] === "'") {
    const end = charLiteralEnd(src, index + 1)
    return end === null ? null : { end, kind: "literal" }
  }
  return null
}

function step(src: string, index: number): Step {
  const pair = src.slice(index, index + 2)
  if (pair === "//") return { end: lineCommentEnd(src, index), kind: "comment" }
  if (pair === "/*") return { end: blockCommentEnd(src, index), kind: "comment" }
  const char = src[index] ?? ""
  if (char === '"') return { end: quotedEnd(src, index), kind: "literal" }
  if (char === "'") {
    const end = charLiteralEnd(src, index)
    return end === null ? { end: index + 1, kind: "code" } : { end, kind: "literal" }
  }
  const previousIsIdent = index > 0 && IDENT_CHAR.test(src[index - 1] ?? "")
  if (!previousIsIdent && (char === "r" || char === "b" || char === "c")) {
    const literal = prefixedLiteral(src, index)
    if (literal) return literal
  }
  if (IDENT_CHAR.test(char)) {
    let end = index + 1
    while (end < src.length && IDENT_CHAR.test(src[end] ?? "")) end += 1
    return { end, kind: "code" }
  }
  return { end: index + 1, kind: "code" }
}

export function lexRust(src: string): RustLex {
  const comments: CommentSpan[] = []
  const literals: { start: number; end: number }[] = []
  let index = 0
  while (index < src.length) {
    const next = step(src, index)
    if (next.kind === "comment") comments.push(spanOf(src, index, next.end))
    if (next.kind === "literal") literals.push({ start: index, end: next.end })
    index = Math.max(next.end, index + 1)
  }
  return { comments, literals }
}

export function maskRanges(src: string, ranges: readonly { readonly start: number; readonly end: number }[]): string {
  const sorted = [...ranges].sort((left, right) => left.start - right.start)
  const parts: string[] = []
  let cursor = 0
  for (const range of sorted) {
    if (range.start < cursor) continue
    parts.push(src.slice(cursor, range.start), src.slice(range.start, range.end).replace(/[^\n]/g, " "))
    cursor = range.end
  }
  parts.push(src.slice(cursor))
  return parts.join("")
}

export function maskedRust(src: string, lex: RustLex = lexRust(src)): string {
  return maskRanges(src, [...lex.comments, ...lex.literals])
}
