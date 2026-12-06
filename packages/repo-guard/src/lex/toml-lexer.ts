import { lineEndOf } from "./line-text"
import { spanOf, type CommentSpan } from "./span"

const BACKSLASH = "\\"

function multilineEnd(src: string, start: number, fence: string, escapes: boolean): number {
  let index = start + 3
  while (index < src.length) {
    if (escapes && src[index] === BACKSLASH) index += 2
    else if (src.startsWith(fence, index)) {
      let end = index + 3
      while (src[end] === fence[0] && end - index < 5) end += 1
      return end
    } else index += 1
  }
  return src.length
}

function singleLineEnd(src: string, start: number, quote: string, escapes: boolean): number {
  const limit = lineEndOf(src, start)
  let index = start + 1
  while (index < limit) {
    if (escapes && src[index] === BACKSLASH) index += 2
    else if (src[index] === quote) return index + 1
    else index += 1
  }
  return limit
}

function step(src: string, index: number, comments: CommentSpan[]): number {
  const char = src[index]
  if (char === "#") {
    const end = lineEndOf(src, index)
    comments.push(spanOf(src, index, end))
    return end
  }
  if (src.startsWith('"""', index)) return multilineEnd(src, index, '"""', true)
  if (src.startsWith("'''", index)) return multilineEnd(src, index, "'''", false)
  if (char === '"') return singleLineEnd(src, index, '"', true)
  if (char === "'") return singleLineEnd(src, index, "'", false)
  return index + 1
}

export function tomlCommentSpans(src: string): CommentSpan[] {
  const comments: CommentSpan[] = []
  let index = 0
  while (index < src.length) index = Math.max(step(src, index, comments), index + 1)
  return comments
}
