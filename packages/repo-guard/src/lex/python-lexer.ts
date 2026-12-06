import { lineEndOf } from "./line-text"
import { spanOf, type CommentSpan } from "./span"

const BACKSLASH = "\\"
const STRING_PREFIX = /^(?:[rRbBuUfFtT]|[rR][bBfFtT]|[bBfFtT][rR])?(?:'''|"""|'|")/

type StringStart = { readonly quote: string; readonly bodyStart: number }

function stringStartAt(src: string, index: number): StringStart | null {
  const previous = src[index - 1] ?? ""
  if (/[A-Za-z0-9_]/.test(previous)) return null
  const match = STRING_PREFIX.exec(src.slice(index, index + 5))
  if (!match) return null
  const text = match[0]
  const quote = text.endsWith("'''") || text.endsWith('"""') ? text.slice(-3) : text.slice(-1)
  return { quote, bodyStart: index + text.length }
}

function stringEnd(src: string, start: StringStart): number {
  const triple = start.quote.length === 3
  const limit = triple ? src.length : lineEndOf(src, start.bodyStart)
  let index = start.bodyStart
  while (index < limit) {
    if (src[index] === BACKSLASH) index += 2
    else if (src.startsWith(start.quote, index)) return index + start.quote.length
    else index += 1
  }
  return limit
}

function step(src: string, index: number, comments: CommentSpan[]): number {
  if (src[index] === "#") {
    const end = lineEndOf(src, index)
    comments.push(spanOf(src, index, end))
    return end
  }
  const start = stringStartAt(src, index)
  return start ? stringEnd(src, start) : index + 1
}

export function pythonCommentSpans(src: string): CommentSpan[] {
  const comments: CommentSpan[] = []
  let index = 0
  while (index < src.length) index = Math.max(step(src, index, comments), index + 1)
  return comments
}
