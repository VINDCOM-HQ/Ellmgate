import { spanOf, type CommentSpan } from "./span"

const DOLLAR_TAG = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/

function quotedEnd(src: string, start: number, quote: string): number {
  let index = start + 1
  while (index < src.length) {
    if (src[index] === quote) {
      if (src[index + 1] === quote) {
        index += 2
        continue
      }
      return index + 1
    }
    index += 1
  }
  return src.length
}

function blockEnd(src: string, start: number): number {
  let depth = 1
  let index = start + 2
  while (index < src.length && depth > 0) {
    const pair = src.slice(index, index + 2)
    if (pair === "/*") depth += 1
    if (pair === "*/") depth -= 1
    index += pair === "/*" || pair === "*/" ? 2 : 1
  }
  return index
}

function lineEnd(src: string, start: number): number {
  const newline = src.indexOf("\n", start)
  return newline === -1 ? src.length : newline
}

function dollarEnd(src: string, start: number): number | null {
  const tag = DOLLAR_TAG.exec(src.slice(start, start + 64))
  if (!tag) return null
  const close = src.indexOf(tag[0], start + tag[0].length)
  return close === -1 ? src.length : close + tag[0].length
}

export function sqlCommentSpans(src: string): CommentSpan[] {
  const spans: CommentSpan[] = []
  let index = 0
  while (index < src.length) {
    const pair = src.slice(index, index + 2)
    const char = src[index] ?? ""
    if (pair === "--") {
      const end = lineEnd(src, index)
      spans.push(spanOf(src, index, end))
      index = end
    } else if (pair === "/*") {
      const end = blockEnd(src, index)
      spans.push(spanOf(src, index, end))
      index = end
    } else if (char === "'" || char === '"') {
      index = quotedEnd(src, index, char)
    } else if (char === "$") {
      index = dollarEnd(src, index) ?? index + 1
    } else {
      index += 1
    }
  }
  return spans
}

export function isSqlDirective(text: string): boolean {
  return /^-->\s*statement-breakpoint\s*$/.test(text.trim())
}
