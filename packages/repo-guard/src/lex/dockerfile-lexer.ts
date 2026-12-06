import { sourceLines, type SourceLine } from "./line-text"
import { spanOf, type CommentSpan } from "./span"

type Heredoc = { readonly delimiter: string; readonly stripTabs: boolean }

const HEREDOC_START = /<<(-?)(["']?)([A-Za-z_][\w.-]*)\2/g
const PARSER_DIRECTIVE = /^#\s*(syntax|escape|check)\s*=\s*\S/i

function heredocsIn(text: string): Heredoc[] {
  return [...text.matchAll(HEREDOC_START)].map((match) => ({
    delimiter: match[3] ?? "",
    stripTabs: match[1] === "-",
  }))
}

function closesHeredoc(text: string, heredoc: Heredoc): boolean {
  return (heredoc.stripTabs ? text.replace(/^\t+/, "") : text) === heredoc.delimiter
}

function commentOn(src: string, line: SourceLine): CommentSpan | null {
  const offset = line.text.length - line.text.trimStart().length
  if (line.text[offset] !== "#") return null
  return spanOf(src, line.start + offset, line.start + line.text.length)
}

export function dockerfileCommentSpans(src: string): CommentSpan[] {
  const comments: CommentSpan[] = []
  const pending: Heredoc[] = []
  for (const line of sourceLines(src)) {
    const open = pending[0]
    if (open !== undefined) {
      if (closesHeredoc(line.text, open)) pending.shift()
      continue
    }
    const comment = commentOn(src, line)
    if (comment !== null) comments.push(comment)
    else pending.push(...heredocsIn(line.text))
  }
  return comments
}

export function dockerfileDirectivesEnd(src: string): number {
  const leading = sourceLines(src).find((line) => !PARSER_DIRECTIVE.test(line.text.trim()))
  return leading === undefined ? src.length : leading.start
}

export function isDockerfileDirective(span: CommentSpan, src: string): boolean {
  return span.start < dockerfileDirectivesEnd(src) && PARSER_DIRECTIVE.test(span.text.trim())
}
