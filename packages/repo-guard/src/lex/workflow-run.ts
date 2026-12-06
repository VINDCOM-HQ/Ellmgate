import { indentOf, isBlank, type SourceLine } from "./line-text"
import { powershellCommentSpans } from "./powershell-lexer"
import { pythonCommentSpans } from "./python-lexer"
import { shellCommentSpans } from "./shell-lexer"
import { spanOf, type CommentSpan } from "./span"
import { lexYaml, type YamlBlockScalar, type YamlLex } from "./yaml-lexer"

export type RunShell = "shell" | "powershell" | "python"

type Body = {
  readonly text: string
  readonly bodyStarts: readonly number[]
  readonly sourceStarts: readonly number[]
}

const SHELL_KEY = /^shell:\s*["']?([A-Za-z0-9_.-]*)/
const DASH_PREFIX = /^-[ \t]+/

export function isWorkflowYamlPath(path: string): boolean {
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return true
  return /(?:^|\/)action\.ya?ml$/.test(path)
}

function shellValueAt(text: string, column: number): string | null {
  const indent = indentOf(text)
  const dash = DASH_PREFIX.exec(text.slice(indent))
  const keyColumn = dash ? indent + dash[0].length : indent
  if (keyColumn !== column) return null
  const match = SHELL_KEY.exec(text.slice(column))
  return match ? (match[1] ?? "") : null
}

function isSkippable(text: string): boolean {
  return isBlank(text) || text.trimStart().startsWith("#")
}

function siblingShellAbove(lines: readonly SourceLine[], block: YamlBlockScalar): string | null {
  const header = lines[block.headerLine]?.text ?? ""
  if (indentOf(header) < block.keyColumn) return null
  for (let index = block.headerLine - 1; index >= 0; index -= 1) {
    const text = lines[index]?.text ?? ""
    if (isSkippable(text)) continue
    const indent = indentOf(text)
    if (indent > block.keyColumn) continue
    const value = shellValueAt(text, block.keyColumn)
    if (value !== null || indent < block.keyColumn) return value
  }
  return null
}

function siblingShellBelow(lines: readonly SourceLine[], block: YamlBlockScalar): string | null {
  for (let index = block.endLine; index < lines.length; index += 1) {
    const text = lines[index]?.text ?? ""
    if (isSkippable(text)) continue
    const indent = indentOf(text)
    if (indent < block.keyColumn) return null
    if (indent > block.keyColumn) continue
    const value = shellValueAt(text, block.keyColumn)
    if (value !== null) return value
  }
  return null
}

export function runShellOf(lines: readonly SourceLine[], block: YamlBlockScalar): RunShell | null {
  const value = siblingShellAbove(lines, block) ?? siblingShellBelow(lines, block) ?? ""
  if (value === "" || value === "bash" || value === "sh") return "shell"
  if (value === "pwsh" || value === "powershell") return "powershell"
  if (/^python[0-9.]*$/.test(value)) return "python"
  return null
}

function bodyOf(lines: readonly SourceLine[], block: YamlBlockScalar): Body {
  const slice = lines.slice(block.firstLine, block.endLine)
  const texts = slice.map((line) => (isBlank(line.text) ? "" : line.text.slice(block.contentIndent)))
  const sourceStarts = slice.map((line) => (isBlank(line.text) ? line.start : line.start + block.contentIndent))
  const bodyStarts = texts.reduce<number[]>(
    (starts, text, index) =>
      index === 0 ? [0] : [...starts, (starts.at(-1) ?? 0) + (texts[index - 1]?.length ?? 0) + 1],
    [],
  )
  return { text: texts.join("\n"), bodyStarts, sourceStarts }
}

function toSource(body: Body, offset: number): number {
  let line = 0
  while (line + 1 < body.bodyStarts.length && (body.bodyStarts[line + 1] ?? 0) <= offset) line += 1
  return (body.sourceStarts[line] ?? 0) + offset - (body.bodyStarts[line] ?? 0)
}

function runLexer(shell: RunShell): (text: string) => CommentSpan[] {
  switch (shell) {
    case "shell":
      return shellCommentSpans
    case "powershell":
      return powershellCommentSpans
    case "python":
      return pythonCommentSpans
  }
}

function blockSpans(src: string, lines: readonly SourceLine[], block: YamlBlockScalar): CommentSpan[] {
  const shell = runShellOf(lines, block)
  if (shell === null || block.firstLine >= block.endLine) return []
  const body = bodyOf(lines, block)
  const spans = runLexer(shell)(body.text)
  return spans.map((span) => spanOf(src, toSource(body, span.start), toSource(body, span.end)))
}

export function workflowRunCommentSpans(src: string, lex: YamlLex): CommentSpan[] {
  return lex.blocks.filter((block) => block.key === "run").flatMap((block) => blockSpans(src, lex.lines, block))
}

export function yamlFileCommentSpans(src: string, path: string, lex: YamlLex = lexYaml(src)): CommentSpan[] {
  const embedded = isWorkflowYamlPath(path) ? workflowRunCommentSpans(src, lex) : []
  return [...lex.comments, ...embedded].sort((left, right) => left.start - right.start)
}
