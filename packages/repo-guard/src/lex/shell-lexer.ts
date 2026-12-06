import { lineEndOf, nextLineStart } from "./line-text"
import { spanOf, type CommentSpan } from "./span"

type Heredoc = { readonly delimiter: string; readonly stripTabs: boolean }

type Scanner = {
  readonly src: string
  readonly comments: CommentSpan[]
  readonly heredocs: Heredoc[]
}

const WORD_BREAK = new Set([" ", "\t", "\n", "\r", ";", "&", "|", "(", ")", "<", ">"])
const DELIMITER_STOP = /[\s;&|()<>]/
const BACKSLASH = "\\"

function atWordStart(src: string, index: number): boolean {
  return index === 0 || WORD_BREAK.has(src[index - 1] ?? "")
}

function singleQuotedEnd(src: string, start: number): number {
  const close = src.indexOf("'", start + 1)
  return close === -1 ? src.length : close + 1
}

function ansiQuotedEnd(src: string, start: number): number {
  let index = start
  while (index < src.length && src[index] !== "'") index += src[index] === BACKSLASH ? 2 : 1
  return Math.min(index + 1, src.length)
}

function arithmeticEnd(src: string, start: number): number {
  let depth = 2
  let index = start
  while (index < src.length && depth > 0) {
    if (src[index] === "(") depth += 1
    if (src[index] === ")") depth -= 1
    index += 1
  }
  return index
}

function backtickEnd(src: string, start: number): number {
  let index = start
  while (index < src.length && src[index] !== "`") index += src[index] === BACKSLASH ? 2 : 1
  return Math.min(index + 1, src.length)
}

function braceEnd(scanner: Scanner, start: number): number {
  const src = scanner.src
  let depth = 1
  let index = start
  while (index < src.length && depth > 0) {
    const char = src[index]
    if (char === BACKSLASH) index += 2
    else if (char === "'") index = singleQuotedEnd(src, index)
    else if (char === '"') index = doubleQuotedEnd(scanner, index + 1)
    else {
      if (char === "{") depth += 1
      if (char === "}") depth -= 1
      index += 1
    }
  }
  return index
}

function dollarEnd(scanner: Scanner, index: number, inDouble: boolean): number {
  const src = scanner.src
  const next = src[index + 1]
  if (!inDouble && next === "'") return ansiQuotedEnd(src, index + 2)
  if (!inDouble && next === '"') return doubleQuotedEnd(scanner, index + 2)
  if (next === "(" && src[index + 2] === "(") return arithmeticEnd(src, index + 3)
  if (next === "(") return scanCode(scanner, index + 2, true)
  if (next === "{") return braceEnd(scanner, index + 2)
  return index + 1
}

function doubleQuotedEnd(scanner: Scanner, start: number): number {
  const src = scanner.src
  let index = start
  while (index < src.length) {
    const char = src[index]
    if (char === BACKSLASH) index += 2
    else if (char === '"') return index + 1
    else if (char === "$") index = dollarEnd(scanner, index, true)
    else if (char === "`") index = backtickEnd(src, index + 1)
    else index += 1
  }
  return src.length
}

function readDelimiter(src: string, start: number): { readonly word: string; readonly end: number } {
  let index = start
  let word = ""
  while (index < src.length && !DELIMITER_STOP.test(src[index] ?? "")) {
    const char = src[index] ?? ""
    if (char === "'" || char === '"') {
      const close = src.indexOf(char, index + 1)
      const end = close === -1 ? src.length : close
      word += src.slice(index + 1, end)
      index = end + 1
    } else if (char === BACKSLASH) {
      word += src[index + 1] ?? ""
      index += 2
    } else {
      word += char
      index += 1
    }
  }
  return { word, end: index }
}

function heredocStartEnd(scanner: Scanner, index: number): number {
  const src = scanner.src
  const stripTabs = src[index + 2] === "-"
  let cursor = index + (stripTabs ? 3 : 2)
  while (src[cursor] === " " || src[cursor] === "\t") cursor += 1
  const { word, end } = readDelimiter(src, cursor)
  if (word.length === 0) return index + 2
  scanner.heredocs.push({ delimiter: word, stripTabs })
  return end
}

function heredocBodiesEnd(scanner: Scanner, lineStart: number): number {
  const src = scanner.src
  let cursor = lineStart
  while (scanner.heredocs.length > 0) {
    const heredoc = scanner.heredocs.shift()
    if (heredoc === undefined) break
    while (cursor < src.length) {
      const text = src.slice(cursor, lineEndOf(src, cursor))
      cursor = nextLineStart(src, cursor)
      if ((heredoc.stripTabs ? text.replace(/^\t+/, "") : text) === heredoc.delimiter) break
    }
  }
  return cursor
}

function codeStep(scanner: Scanner, index: number): number {
  const src = scanner.src
  const char = src[index]
  if (char === "\n") return heredocBodiesEnd(scanner, index + 1)
  if (char === BACKSLASH) return index + 2
  if (char === "#" && atWordStart(src, index)) {
    const end = lineEndOf(src, index)
    scanner.comments.push(spanOf(src, index, end))
    return end
  }
  if (char === "'") return singleQuotedEnd(src, index)
  if (char === '"') return doubleQuotedEnd(scanner, index + 1)
  if (char === "`") return backtickEnd(src, index + 1)
  if (char === "$") return dollarEnd(scanner, index, false)
  if (char === "(" && src[index + 1] === "(" && atWordStart(src, index)) return arithmeticEnd(src, index + 2)
  if (src.startsWith("<<<", index)) return index + 3
  if (src.startsWith("<<", index)) return heredocStartEnd(scanner, index)
  return index + 1
}

function scanCode(scanner: Scanner, start: number, nested: boolean): number {
  const src = scanner.src
  let depth = 0
  let index = start
  while (index < src.length) {
    const char = src[index]
    const next = Math.max(codeStep(scanner, index), index + 1)
    if (nested && char === ")") {
      if (depth === 0) return index + 1
      depth -= 1
    }
    if (nested && char === "(" && next === index + 1) depth += 1
    index = next
  }
  return src.length
}

export function shellCommentSpans(src: string): CommentSpan[] {
  const scanner: Scanner = { src, comments: [], heredocs: [] }
  scanCode(scanner, 0, false)
  return scanner.comments
}
