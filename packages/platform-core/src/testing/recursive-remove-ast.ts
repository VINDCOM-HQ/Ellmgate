import ts from "typescript"
import { collectRemovalBindings, removalKind, unwrap, type RemovalBindings } from "./recursive-remove-bindings"

const COMMAND_FUNCTIONS = new Set([
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "execa",
  "execaSync",
  "execaCommand",
  "execaCommandSync",
  "spawn",
  "spawnSync",
])
const RECURSIVE_COMMANDS: readonly RegExp[] = [
  /\brm\s+(?:-\S+\s+)*(?:-\w*[rR]\w*|--recursive)\b/,
  /\bRemove-Item\b[\s\S]*-Recurse/i,
  /\b(?:rd|rmdir)\s+\/s\b/i,
]
const SVELTE_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script>/g

export type RemovalLine = {
  readonly line: number
  readonly text: string
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.(?:tsx|jsx)$/.test(file)) return ts.ScriptKind.TSX
  if (/\.(?:js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

export function svelteScriptSource(markup: string): string {
  const masked = markup.replace(/[^\n]/g, " ").split("")
  for (const match of markup.matchAll(SVELTE_SCRIPT)) {
    const body = match[1] ?? ""
    const start = (match.index ?? 0) + match[0].indexOf(body)
    for (let offset = 0; offset < body.length; offset += 1) masked[start + offset] = body[offset] ?? " "
  }
  return masked.join("")
}

function propertyNamed(property: ts.ObjectLiteralElementLike, name: string): boolean {
  if (ts.isSpreadAssignment(property)) return true
  const key = property.name
  if (key === undefined) return false
  if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text === name
  return ts.isComputedPropertyName(key)
}

function hasRiskyOptions(args: readonly ts.Expression[]): boolean {
  if (args.some(ts.isSpreadElement)) return true
  const options = args[1]
  if (options === undefined) return false
  const inner = unwrap(options)
  if (!ts.isObjectLiteralExpression(inner)) return true
  return inner.properties.some((property) => propertyNamed(property, "recursive"))
}

function isRiskyIndirectCall(call: ts.CallExpression, bindings: RemovalBindings): boolean | undefined {
  const callee = unwrap(call.expression)
  if (!ts.isPropertyAccessExpression(callee) || !["call", "apply"].includes(callee.name.text)) return undefined
  const kind = removalKind(bindings, callee.expression)
  if (kind === undefined) return undefined
  if (kind === "always") return true
  if (callee.name.text === "call") return hasRiskyOptions(call.arguments.slice(1))
  const list = call.arguments[1]
  if (list === undefined) return false
  const inner = unwrap(list)
  return ts.isArrayLiteralExpression(inner) ? hasRiskyOptions(inner.elements) : true
}

function isRiskyRemovalCall(call: ts.CallExpression, bindings: RemovalBindings): boolean {
  const indirect = isRiskyIndirectCall(call, bindings)
  if (indirect !== undefined) return indirect
  const kind = removalKind(bindings, call.expression)
  if (kind === "always") return true
  return kind === "fs" && hasRiskyOptions(call.arguments)
}

function literalText(node: ts.Node): string {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((span) => ` ${span.literal.text}`)].join("")
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return `${literalText(node.left)} ${literalText(node.right)}`
  }
  if (ts.isParenthesizedExpression(node)) return literalText(node.expression)
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literalText).join(" ")
  return ""
}

function isRecursiveCommand(text: string): boolean {
  return RECURSIVE_COMMANDS.some((pattern) => pattern.test(text))
}

function isShellTag(tag: ts.Expression): boolean {
  const inner = unwrap(tag)
  return (
    (ts.isIdentifier(inner) && inner.text === "$") || (ts.isPropertyAccessExpression(inner) && inner.name.text === "$")
  )
}

function commandName(expression: ts.Expression): string | undefined {
  const callee = unwrap(expression)
  if (ts.isIdentifier(callee)) return callee.text
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text
  return undefined
}

function isRiskyNode(node: ts.Node, bindings: RemovalBindings): boolean {
  if (ts.isCallExpression(node)) {
    if (isRiskyRemovalCall(node, bindings)) return true
    const name = commandName(node.expression)
    return (
      name !== undefined && COMMAND_FUNCTIONS.has(name) && isRecursiveCommand(node.arguments.map(literalText).join(" "))
    )
  }
  if (ts.isTaggedTemplateExpression(node) && isShellTag(node.tag)) {
    return isRecursiveCommand(literalText(node.template))
  }
  return false
}

export function findRecursiveRemovalLines(file: string, text: string): RemovalLine[] {
  const code = file.endsWith(".svelte") ? svelteScriptSource(text) : text
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file))
  const bindings = collectRemovalBindings(source)
  const lines = text.split(/\r?\n/)
  const found = new Set<number>()
  const visit = (node: ts.Node): void => {
    if (isRiskyNode(node, bindings)) found.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...found]
    .toSorted((left, right) => left - right)
    .map((line) => ({ line, text: (lines[line - 1] ?? "").trim() }))
}
