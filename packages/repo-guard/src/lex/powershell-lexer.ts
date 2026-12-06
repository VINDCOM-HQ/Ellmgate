import { lineEndOf, nextLineStart } from "./line-text"
import { spanOf, type CommentSpan } from "./span"

const SINGLE_QUOTES = new Set(["'", "‘", "’", "‚", "‛"])
const DOUBLE_QUOTES = new Set(['"', "“", "”", "„"])
const TOKEN_BREAK = new Set([" ", "\t", "\n", "\r", ";", "|", "&", "(", ")", "{", "}", ",", "="])
const BACKTICK = "`"

function atTokenStart(src: string, index: number): boolean {
  return index === 0 || TOKEN_BREAK.has(src[index - 1] ?? "")
}

function blockCommentEnd(src: string, start: number): number {
  const close = src.indexOf("#>", start + 2)
  return close === -1 ? src.length : close + 2
}

function singleQuotedEnd(src: string, start: number): number {
  let index = start + 1
  while (index < src.length) {
    if (SINGLE_QUOTES.has(src[index] ?? "")) {
      if (SINGLE_QUOTES.has(src[index + 1] ?? "")) index += 2
      else return index + 1
    } else index += 1
  }
  return src.length
}

function doubleQuotedEnd(src: string, start: number, comments: CommentSpan[]): number {
  let index = start + 1
  while (index < src.length) {
    const char = src[index] ?? ""
    if (char === BACKTICK) index += 2
    else if (DOUBLE_QUOTES.has(char)) {
      if (DOUBLE_QUOTES.has(src[index + 1] ?? "")) index += 2
      else return index + 1
    } else if (char === "$" && src[index + 1] === "(") index = scanCode(src, index + 2, comments, true)
    else index += 1
  }
  return src.length
}

function hereStringEnd(src: string, start: number, closer: string): number | null {
  const header = src.slice(start + 2, lineEndOf(src, start))
  if (header.trim().length > 0) return null
  let cursor = nextLineStart(src, start)
  while (cursor < src.length) {
    if (src.startsWith(closer, cursor)) return cursor + closer.length
    cursor = nextLineStart(src, cursor)
  }
  return src.length
}

function bracedVariableEnd(src: string, start: number): number {
  let index = start + 2
  while (index < src.length && src[index] !== "}") index += src[index] === BACKTICK ? 2 : 1
  return Math.min(index + 1, src.length)
}

function codeStep(src: string, index: number, comments: CommentSpan[]): number {
  const char = src[index] ?? ""
  if (src.startsWith("<#", index)) {
    const end = blockCommentEnd(src, index)
    comments.push(spanOf(src, index, end))
    return end
  }
  if (char === "#" && atTokenStart(src, index)) {
    const end = lineEndOf(src, index)
    comments.push(spanOf(src, index, end))
    return end
  }
  if (char === BACKTICK) return index + 2
  if (src.startsWith("@'", index)) return hereStringEnd(src, index, "'@") ?? index + 1
  if (src.startsWith('@"', index)) return hereStringEnd(src, index, '"@') ?? index + 1
  if (SINGLE_QUOTES.has(char)) return singleQuotedEnd(src, index)
  if (DOUBLE_QUOTES.has(char)) return doubleQuotedEnd(src, index, comments)
  if (src.startsWith("${", index)) return bracedVariableEnd(src, index)
  return index + 1
}

function scanCode(src: string, start: number, comments: CommentSpan[], nested: boolean): number {
  let depth = 0
  let index = start
  while (index < src.length) {
    const char = src[index]
    const next = Math.max(codeStep(src, index, comments), index + 1)
    if (nested && char === ")") {
      if (depth === 0) return index + 1
      depth -= 1
    }
    if (nested && char === "(") depth += 1
    index = next
  }
  return src.length
}

export function powershellCommentSpans(src: string): CommentSpan[] {
  const comments: CommentSpan[] = []
  scanCode(src, 0, comments, false)
  return comments
}

export function isPowershellDirective(span: CommentSpan): boolean {
  if (span.start === 0 && span.text.startsWith("#!")) return true
  return /^#requires\s+-\w+/i.test(span.text.trim())
}
