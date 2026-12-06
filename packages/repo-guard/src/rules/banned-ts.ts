import ts from "typescript"
import type { AnalyzedFile } from "../analysis"
import { parseTs } from "../lex/ts-comments"
import type { FileRuleId, Finding } from "../types"
import { finding, type FileRule } from "./rule"

const CONSOLE_METHODS: ReadonlySet<string> = new Set(["log", "debug", "trace"])

type Hit = { readonly pos: number; readonly message: string }

function consoleCall(node: ts.CallExpression): string | null {
  const callee = node.expression
  if (!ts.isPropertyAccessExpression(callee)) return null
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== "console") return null
  return CONSOLE_METHODS.has(callee.name.text) ? callee.name.text : null
}

function calleeName(node: ts.CallExpression | ts.NewExpression): string | null {
  return ts.isIdentifier(node.expression) ? node.expression.text : null
}

function hitFor(node: ts.Node, sourceFile: ts.SourceFile, allowConsole: boolean): Hit | null {
  const pos = node.getStart(sourceFile)
  if (node.kind === ts.SyntaxKind.AnyKeyword) return { pos, message: "the any type is banned; use a precise type" }
  if (ts.isDebuggerStatement(node)) return { pos, message: "debugger statement" }
  if (ts.isCallExpression(node)) {
    const method = allowConsole ? null : consoleCall(node)
    if (method !== null)
      return { pos, message: `console.${method} in source; write CLI output with process.stdout.write` }
    const name = calleeName(node)
    if (name === "eval") return { pos, message: "eval is banned" }
    if (name === "Function") return { pos, message: "the Function constructor is banned" }
  }
  if (ts.isNewExpression(node) && calleeName(node) === "Function") {
    return { pos, message: "the Function constructor is banned" }
  }
  return null
}

export function bannedTsHits(sourceFile: ts.SourceFile, allowConsole: boolean): Hit[] {
  const hits: Hit[] = []
  const stack: ts.Node[] = [sourceFile]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === undefined) break
    const hit = hitFor(node, sourceFile, allowConsole)
    if (hit) hits.push(hit)
    ts.forEachChild(node, (child) => {
      stack.push(child)
    })
  }
  return hits.sort((left, right) => left.pos - right.pos)
}

export function bannedTsFindings(
  rule: FileRuleId,
  file: AnalyzedFile,
  source: string,
  fileName: string,
  offset: number,
): Finding[] {
  const sourceFile = parseTs(source, fileName)
  return bannedTsHits(sourceFile, file.isTest).map((hit) =>
    finding(rule, file, {
      line: file.lineOf(offset + hit.pos),
      message: hit.message,
      match: file.text.slice(offset + hit.pos, offset + hit.pos + 60).split("\n")[0] ?? "",
    }),
  )
}

export const bannedTs: FileRule = {
  id: "banned-ts",
  communityOnly: false,
  needsText: true,
  check: (file) => {
    if (file.language === "ts") return bannedTsFindings("banned-ts", file, file.text, file.path, 0)
    if (file.language !== "svelte") return []
    return (file.svelte()?.scripts ?? []).flatMap((script) =>
      bannedTsFindings(
        "banned-ts",
        file,
        file.text.slice(script.start, script.end),
        script.typescript ? `${file.path}.ts` : `${file.path}.js`,
        script.start,
      ),
    )
  },
}

export const bannedSvelte: FileRule = {
  id: "banned-svelte",
  communityOnly: false,
  needsText: true,
  check: (file) => {
    if (file.language !== "svelte") return []
    return (file.svelte()?.htmlTags ?? []).map((offset) =>
      finding("banned-svelte", file, {
        line: file.lineOf(offset),
        message: "{@html} renders raw markup; it needs a reviewed allowlist entry naming the sanitiser",
        match: file.text.slice(offset, offset + 80).split("\n")[0] ?? "",
      }),
    )
  },
}
