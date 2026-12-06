import ts from "typescript"
import { spanOf, uniqueSpans, type CommentSpan } from "./span"

export function scriptKindFor(fileName: string): ts.ScriptKind {
  if (/\.tsx$/i.test(fileName)) return ts.ScriptKind.TSX
  if (/\.jsx$/i.test(fileName)) return ts.ScriptKind.JSX
  if (/\.[cm]?js$/i.test(fileName)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

export function parseTs(text: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, scriptKindFor(fileName))
}

function isJsDocNode(node: ts.Node): boolean {
  return node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode
}

function isJsxTextKind(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.JsxText || kind === ts.SyntaxKind.JsxTextAllWhiteSpaces
}

function leadingSpans(text: string, pos: number): CommentSpan[] {
  const sameLine = pos === 0 ? [] : (ts.getTrailingCommentRanges(text, pos) ?? [])
  const afterBreak = ts.getLeadingCommentRanges(text, pos) ?? []
  return [...sameLine, ...afterBreak].map((range) => spanOf(text, range.pos, range.end))
}

function nodeSpans(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  text: string,
): { spans: CommentSpan[]; next: readonly ts.Node[] } {
  if (isJsDocNode(node)) return { spans: [], next: [] }
  if (ts.isToken(node)) {
    return { spans: isJsxTextKind(node.kind) ? [] : leadingSpans(text, node.pos), next: [] }
  }
  const children = node.getChildren(sourceFile)
  return { spans: children.length === 0 ? leadingSpans(text, node.pos) : [], next: children }
}

export function tsCommentSpansFrom(sourceFile: ts.SourceFile): CommentSpan[] {
  const text = sourceFile.text
  const stack: ts.Node[] = [sourceFile]
  const found: CommentSpan[][] = []
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined) break
    const visit = nodeSpans(node, sourceFile, text)
    found.push(visit.spans)
    stack.push(...visit.next)
  }
  return uniqueSpans(found.flat())
}

export function tsCommentSpans(text: string, fileName: string): CommentSpan[] {
  return tsCommentSpansFrom(parseTs(text, fileName))
}
