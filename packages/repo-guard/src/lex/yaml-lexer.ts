import { indentOf, isBlank, sourceLines, type SourceLine } from "./line-text"
import { spanOf, type CommentSpan } from "./span"

export type YamlBlockScalar = {
  readonly key: string | null
  readonly keyColumn: number
  readonly headerLine: number
  readonly firstLine: number
  readonly endLine: number
  readonly contentIndent: number
}

export type YamlLex = {
  readonly lines: readonly SourceLine[]
  readonly comments: readonly CommentSpan[]
  readonly blocks: readonly YamlBlockScalar[]
}

type Quote = "'" | '"'

type BlockHeader = {
  readonly key: string | null
  readonly keyColumn: number
  readonly parentIndent: number
  readonly explicit: number | null
}

type OpenBlock = BlockHeader & {
  readonly headerLine: number
  readonly contentIndent: number | null
}

type LineScan = {
  readonly comment: CommentSpan | null
  readonly quote: Quote | null
  readonly flowDepth: number
  readonly header: BlockHeader | null
}

type Cursor = {
  index: number
  nodeStart: boolean
  previousBlank: boolean
  scalarStart: number
  flowDepth: number
  dashColumn: number
  key: { readonly text: string; readonly column: number } | null
}

const BLOCK_HEADER = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?=[ \t]|$)/
const FLOW_CLOSERS = new Set([",", "[", "]", "{", "}"])
const BACKSLASH = "\\"

function isBreak(char: string | undefined): boolean {
  return char === undefined || char === " " || char === "\t"
}

function quotedEnd(text: string, from: number, quote: Quote): number {
  let index = from
  while (index < text.length) {
    const char = text[index]
    if (quote === '"' && char === BACKSLASH) index += 2
    else if (char === quote) {
      if (quote === "'" && text[index + 1] === "'") index += 2
      else return index + 1
    } else index += 1
  }
  return -1
}

function unquote(text: string): string {
  const trimmed = text.trim()
  const first = trimmed[0]
  return (first === '"' || first === "'") && trimmed.endsWith(first) ? trimmed.slice(1, -1) : trimmed
}

function headerFrom(text: string, cursor: Cursor): BlockHeader | null {
  const match = BLOCK_HEADER.exec(text.slice(cursor.index))
  if (!match) return null
  const digit = /[1-9]/.exec(match[0])
  const parentIndent = cursor.key?.column ?? cursor.dashColumn
  cursor.index += match[0].length
  cursor.nodeStart = false
  return {
    key: cursor.key?.text ?? null,
    keyColumn: parentIndent,
    parentIndent,
    explicit: digit ? Number(digit[0]) : null,
  }
}

function nodeStartStep(text: string, cursor: Cursor): Quote | BlockHeader | null {
  const char = text[cursor.index] ?? ""
  const next = text[cursor.index + 1]
  if (char === "'" || char === '"') {
    cursor.scalarStart = cursor.index
    const end = quotedEnd(text, cursor.index + 1, char)
    if (end === -1) return char
    cursor.index = end
    cursor.nodeStart = false
    return null
  }
  if ((char === "-" || char === "?" || char === ":") && isBreak(next)) {
    if (char === "-") cursor.dashColumn = cursor.index
    cursor.index += 1
    return null
  }
  if (char === "|" || char === ">") {
    const header = headerFrom(text, cursor)
    if (header !== null) return header
  }
  if (char === "&" || char === "!" || char === "*") {
    while (cursor.index < text.length && !isBreak(text[cursor.index])) cursor.index += 1
    cursor.nodeStart = char !== "*"
    return null
  }
  if (char === "[" || char === "{") {
    cursor.flowDepth += 1
    cursor.index += 1
    return null
  }
  if (cursor.flowDepth > 0 && (char === "]" || char === "}" || char === ",")) {
    if (char !== ",") cursor.flowDepth -= 1
    cursor.nodeStart = char === ","
    cursor.index += 1
    return null
  }
  cursor.scalarStart = cursor.index
  cursor.nodeStart = false
  cursor.index += 1
  return null
}

function scalarStep(text: string, cursor: Cursor): void {
  const char = text[cursor.index] ?? ""
  const next = text[cursor.index + 1]
  const endsKey = char === ":" && (isBreak(next) || (cursor.flowDepth > 0 && FLOW_CLOSERS.has(next ?? "")))
  if (endsKey) {
    if (cursor.scalarStart >= 0) {
      cursor.key = { text: unquote(text.slice(cursor.scalarStart, cursor.index)), column: cursor.scalarStart }
    }
    cursor.scalarStart = -1
    cursor.nodeStart = true
  } else if (cursor.flowDepth > 0 && char === ",") {
    cursor.nodeStart = true
  } else if (cursor.flowDepth > 0 && (char === "]" || char === "}")) {
    cursor.flowDepth -= 1
  }
  cursor.index += 1
}

function scanLine(line: SourceLine, quote: Quote | null, flowDepth: number): LineScan {
  const text = line.text
  const resumed = quote === null ? 0 : quotedEnd(text, 0, quote)
  if (resumed === -1) return { comment: null, quote, flowDepth, header: null }
  const cursor: Cursor = {
    index: resumed,
    nodeStart: quote === null,
    previousBlank: quote === null,
    scalarStart: -1,
    flowDepth,
    dashColumn: -1,
    key: null,
  }
  let header: BlockHeader | null = null
  while (cursor.index < text.length) {
    const char = text[cursor.index]
    if (char === " " || char === "\t") {
      cursor.previousBlank = true
      cursor.index += 1
      continue
    }
    if (char === "#" && cursor.previousBlank) {
      const comment = spanOf(text, cursor.index, text.length)
      return {
        comment: { ...comment, start: line.start + comment.start, end: line.start + comment.end },
        quote: null,
        flowDepth: cursor.flowDepth,
        header,
      }
    }
    cursor.previousBlank = false
    if (!cursor.nodeStart) {
      scalarStep(text, cursor)
      continue
    }
    const outcome = nodeStartStep(text, cursor)
    if (outcome === "'" || outcome === '"')
      return { comment: null, quote: outcome, flowDepth: cursor.flowDepth, header }
    if (outcome !== null) header = outcome
  }
  return { comment: null, quote: null, flowDepth: cursor.flowDepth, header }
}

function belongsToBlock(
  open: OpenBlock,
  text: string,
): { readonly inside: boolean; readonly contentIndent: number | null } {
  if (isBlank(text)) return { inside: true, contentIndent: open.contentIndent }
  const indent = indentOf(text)
  if (open.contentIndent === null) {
    return indent > open.parentIndent ? { inside: true, contentIndent: indent } : { inside: false, contentIndent: null }
  }
  return { inside: indent >= open.contentIndent, contentIndent: open.contentIndent }
}

function closed(open: OpenBlock, endLine: number): YamlBlockScalar {
  return {
    key: open.key,
    keyColumn: open.keyColumn,
    headerLine: open.headerLine,
    firstLine: open.headerLine + 1,
    endLine,
    contentIndent: open.contentIndent ?? open.parentIndent + 1,
  }
}

function opened(header: BlockHeader, headerLine: number): OpenBlock {
  const contentIndent = header.explicit === null ? null : Math.max(header.parentIndent, 0) + header.explicit
  return { ...header, headerLine, contentIndent }
}

export function lexYaml(src: string): YamlLex {
  const lines = sourceLines(src)
  const comments: CommentSpan[] = []
  const blocks: YamlBlockScalar[] = []
  let open: OpenBlock | null = null
  let quote: Quote | null = null
  let flowDepth = 0
  for (const [index, line] of lines.entries()) {
    if (open !== null) {
      const current: OpenBlock = open
      const membership = belongsToBlock(current, line.text)
      if (membership.inside) {
        open = { ...current, contentIndent: membership.contentIndent }
        continue
      }
      blocks.push(closed(current, index))
      open = null
    }
    const scan = scanLine(line, quote, flowDepth)
    quote = scan.quote
    flowDepth = scan.flowDepth
    if (scan.comment !== null) comments.push(scan.comment)
    if (scan.header !== null) open = opened(scan.header, index)
  }
  if (open !== null) blocks.push(closed(open, lines.length))
  return { lines, comments, blocks }
}

export function yamlCommentSpans(src: string): CommentSpan[] {
  return [...lexYaml(src).comments]
}
