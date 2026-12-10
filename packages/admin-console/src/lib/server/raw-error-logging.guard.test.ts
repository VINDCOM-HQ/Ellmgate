import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import ts from "typescript"

const PACKAGE_DIR = join(import.meta.dir, "..", "..", "..")

const SCANNED_TREES = ["src/lib", "src/routes", "src/params", "scripts/vendor"]
const SCANNED_FILES = [
  "src/hooks.server.ts",
  "src/hooks.ts",
  "server.js",
  "scripts/startup.ts",
  "scripts/run-migrations.ts",
  "scripts/enterprise-console-migrations.ts",
  "scripts/extension-databases.ts",
  "scripts/seed-branding.mjs",
  "scripts/hydrate-package-dotenv.mjs",
  "scripts/log-safety.ts",
  "scripts/log-text-redaction.ts",
  "scripts/boot-logger.ts",
  "scripts/boot-fatal.ts",
  "scripts/boot-fatal-handlers.ts",
]
const WHOLE_TREE_SCAN_TIMEOUT_MS = 60_000
const CONSOLE_SINKS = new Set(["src/lib/server/server-logger.ts"])
const CONSOLE_NAME_DEFINITIONS = new Set(["src/lib/server/subject-space.ts"])
const STREAM_SINKS = new Set(["scripts/boot-logger.ts"])
const STACK_READERS = new Set(["scripts/log-safety.ts"])
const SCRIPT_EXTENSIONS = [".ts", ".js", ".mjs", ".cjs"]
const SVELTE_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script>/g
const SVELTE_STYLE = /<style\b[^>]*>[\s\S]*?<\/style>/g
const UTIL_MODULES = new Set(["util", "node:util"])
const CONSOLE_MODULES = new Set(["console", "node:console"])
const PROCESS_MODULES = new Set(["process", "node:process"])
const VM_MODULES = new Set(["vm", "node:vm"])
const STREAM_NAMES = new Set(["stdout", "stderr"])
const UTIL_INSPECTING_NAMES = new Set(["inspect", "format", "formatWithOptions"])
const WRITE_CALLS = new Set(["writeSync", "write", "writeFileSync", "appendFileSync", "appendFile", "writeFile"])
const STANDARD_STREAM_PATHS = new Set([
  "/dev/stdout",
  "/dev/stderr",
  "/dev/fd/1",
  "/dev/fd/2",
  "/proc/self/fd/1",
  "/proc/self/fd/2",
])
const SENSITIVE_STRINGS: Readonly<Record<string, string>> = {
  console: "console",
  "node:console": "console",
  stack: "stack",
  inspect: "util-inspect",
  stdout: "process-stream",
  stderr: "process-stream",
}

type Finding = { readonly file: string; readonly line: number; readonly rule: string; readonly text: string }

interface FileContext {
  readonly processAliases: Set<string>
  readonly utilAliases: Set<string>
  readonly constants: Map<string, string>
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? walk(full) : [full]
  })
}

function isTest(path: string): boolean {
  return /\.(?:test|spec)\.[cm]?[jt]s$/.test(path) || path.endsWith(".d.ts")
}

function toPosix(path: string): string {
  return path.split(sep).join("/")
}

function isServerRouteFile(path: string): boolean {
  const name = path.split("/").at(-1) ?? ""
  return /^\+server\.[cm]?[jt]s$/.test(name) || /\.server\.[cm]?[jt]s$/.test(name)
}

function isScanned(relativePath: string): boolean {
  if (isTest(relativePath) || relativePath.startsWith("src/lib/server/vendor/")) return false
  if (relativePath.endsWith(".svelte")) return true
  if (!SCRIPT_EXTENSIONS.some((extension) => relativePath.endsWith(extension))) return false
  if (relativePath.startsWith("src/routes/")) return isServerRouteFile(relativePath)
  return true
}

function serverSources(): string[] {
  const trees = SCANNED_TREES.flatMap((tree) => walk(join(PACKAGE_DIR, tree)))
  const files = SCANNED_FILES.map((file) => join(PACKAGE_DIR, file)).filter((file) => existsSync(file))
  return [...new Set([...trees, ...files])].map((file) => toPosix(relative(PACKAGE_DIR, file))).filter(isScanned)
}

function skipJsString(text: string, start: number): number {
  const quote = text[start]
  let index = start + 1
  while (index < text.length && text[index] !== quote) index += text[index] === "\\" ? 2 : 1
  return index + 1
}

function braceExpressions(markup: string): string[] {
  const expressions: string[] = []
  let index = 0
  while (index < markup.length) {
    if (markup[index] !== "{") {
      index += 1
      continue
    }
    let depth = 1
    let cursor = index + 1
    while (cursor < markup.length && depth > 0) {
      const char = markup[cursor]
      if (char === '"' || char === "'" || char === "`") {
        cursor = skipJsString(markup, cursor)
        continue
      }
      if (char === "{") depth += 1
      if (char === "}") depth -= 1
      cursor += 1
    }
    expressions.push(markup.slice(index + 1, cursor - 1))
    index = cursor
  }
  return expressions
}

function markupStatement(expression: string): string | undefined {
  const trimmed = expression.trim()
  if (/^(?:\/|:else$|:then\b|:catch\b|#snippet\b)/.test(trimmed)) return undefined
  const each = /^#each\s+([\s\S]*?)\s+as\s([\s\S]*)$/.exec(trimmed)
  if (each) {
    const key = /\s\(([\s\S]*)\)\s*$/.exec(each[2] ?? "")
    return key ? `;(${each[1]});\n;(${key[1]});` : `;(${each[1]});`
  }
  const constDeclaration = /^@const\s+([\s\S]*)$/.exec(trimmed)
  if (constDeclaration) return `const ${constDeclaration[1]};`
  const keyword = /^(?:#if|#await|#key|:else\s+if|@html|@render|@debug)\s+([\s\S]*)$/.exec(trimmed)
  return `;(${keyword ? keyword[1] : trimmed});`
}

function extractScripts(svelte: string): string {
  const scripts = [...svelte.matchAll(SVELTE_SCRIPT)].map((match) => match[1] ?? "")
  const markup = svelte.replace(SVELTE_SCRIPT, " ").replace(SVELTE_STYLE, " ")
  const statements = braceExpressions(markup).flatMap((expression) => markupStatement(expression) ?? [])
  return [...scripts, ...statements].join("\n")
}

function sourceTextOf(relativePath: string): string {
  const raw = readFileSync(join(PACKAGE_DIR, relativePath), "utf8")
  return relativePath.endsWith(".svelte") ? extractScripts(raw) : raw
}

function isGlobalObject(node: ts.Expression): boolean {
  return ts.isIdentifier(node) && ["globalThis", "global", "window", "self"].includes(node.text)
}

function unwrap(node: ts.Expression): ts.Expression {
  if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)) return unwrap(node.expression)
  return node
}

function moduleSpecifierOf(node: ts.Expression): string | undefined {
  const call = unwrap(node)
  if (!ts.isCallExpression(call)) return undefined
  const isLoader =
    call.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(call.expression) && call.expression.text === "require")
  const first = call.arguments[0]
  return isLoader && first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined
}

function isProcess(node: ts.Expression, context: FileContext): boolean {
  const target = unwrap(node)
  if (ts.isIdentifier(target)) {
    return target.text === "process" || target.text === "Bun" || context.processAliases.has(target.text)
  }
  if (ts.isPropertyAccessExpression(target)) return target.name.text === "process" && isGlobalObject(target.expression)
  return PROCESS_MODULES.has(moduleSpecifierOf(target) ?? "")
}

function isUtil(node: ts.Expression, context: FileContext): boolean {
  const target = unwrap(node)
  if (ts.isIdentifier(target)) return target.text === "util" || context.utilAliases.has(target.text)
  return UTIL_MODULES.has(moduleSpecifierOf(target) ?? "")
}

function foldString(node: ts.Node, context: FileContext): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isParenthesizedExpression(node)) return foldString(node.expression, context)
  if (ts.isIdentifier(node)) return context.constants.get(node.text)
  if (ts.isTemplateExpression(node)) {
    const parts = node.templateSpans.map((span) => {
      const value = foldString(span.expression, context)
      return value === undefined ? undefined : value + span.literal.text
    })
    return parts.every((part) => part !== undefined) ? node.head.text + parts.join("") : undefined
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = foldString(node.left, context)
    const right = foldString(node.right, context)
    return left !== undefined && right !== undefined ? left + right : undefined
  }
  return undefined
}

function collectContext(source: ts.SourceFile): FileContext {
  const context: FileContext = { processAliases: new Set(), utilAliases: new Set(), constants: new Map() }
  const record = (name: string, specifier: string | undefined): void => {
    if (PROCESS_MODULES.has(specifier ?? "")) context.processAliases.add(name)
    if (UTIL_MODULES.has(specifier ?? "")) context.utilAliases.add(name)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      if (clause?.name) record(clause.name.text, node.moduleSpecifier.text)
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        record(clause.namedBindings.name.text, node.moduleSpecifier.text)
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      for (const element of node.name.elements) {
        const property = element.propertyName?.getText(source)
        if (property !== "default" || !ts.isIdentifier(element.name)) continue
        if (isProcess(node.initializer, context)) context.processAliases.add(element.name.text)
        if (isUtil(node.initializer, context)) context.utilAliases.add(element.name.text)
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = node.name.text
      if (isProcess(node.initializer, context)) context.processAliases.add(name)
      if (isUtil(node.initializer, context)) context.utilAliases.add(name)
      const isConst = (node.parent.flags & ts.NodeFlags.Const) !== 0
      const folded = isConst ? foldString(node.initializer, context) : undefined
      if (folded !== undefined) context.constants.set(name, folded)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return context
}

function isOuterExpression(node: ts.Node): boolean {
  const parent = node.parent
  if (parent && ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken) return false
  return !(parent && ts.isTemplateSpan(parent))
}

function isNonValuePosition(node: ts.Node): boolean {
  const parent = node.parent
  if (!parent) return false
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true
  if (ts.isLiteralTypeNode(parent)) return true
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true
  if (ts.isExternalModuleReference(parent)) return true
  return false
}

function sensitiveStringRule(node: ts.Node, context: FileContext): string | undefined {
  const isCandidate =
    ts.isStringLiteralLike(node) ||
    ts.isTemplateExpression(node) ||
    (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
  if (!isCandidate || !isOuterExpression(node) || isNonValuePosition(node)) return undefined
  const value = foldString(node, context)
  if (value === undefined) return undefined
  if (STANDARD_STREAM_PATHS.has(value)) return "process-stream"
  return SENSITIVE_STRINGS[value]
}

function isConsoleReference(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) || node.text !== "console") return false
  const parent = node.parent
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return isGlobalObject(parent.expression)
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false
  return true
}

function isMemberName(parent: ts.Node, node: ts.Identifier): boolean {
  const member =
    ts.isMethodSignature(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isPropertyAssignment(parent)
  return member && parent.name === node
}

function isDynamicCode(node: ts.Node): boolean {
  if (ts.isIdentifier(node) && node.text === "eval") {
    const parent = node.parent
    if (isMemberName(parent, node)) return false
    return !(ts.isPropertyAccessExpression(parent) && parent.name === node && !isGlobalObject(parent.expression))
  }
  if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression)) {
    return node.expression.text === "Function"
  }
  return false
}

function moduleRules(specifier: string | undefined, named: readonly string[]): string[] {
  if (specifier === undefined) return []
  if (CONSOLE_MODULES.has(specifier)) return ["console"]
  if (VM_MODULES.has(specifier)) return ["dynamic-code"]
  if (PROCESS_MODULES.has(specifier) && named.some((name) => STREAM_NAMES.has(name))) return ["process-stream"]
  if (UTIL_MODULES.has(specifier) && named.some((name) => UTIL_INSPECTING_NAMES.has(name))) return ["util-inspect"]
  return []
}

function importRules(node: ts.ImportDeclaration): string[] {
  if (!ts.isStringLiteral(node.moduleSpecifier)) return []
  const named =
    node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)
      ? node.importClause.namedBindings.elements.map((element) => (element.propertyName ?? element.name).text)
      : []
  return moduleRules(node.moduleSpecifier.text, named)
}

function bindingRules(node: ts.BindingElement, context: FileContext): string[] {
  const property = (node.propertyName ?? node.name).getText().replaceAll(/["'`]/g, "")
  if (property === "stack") return ["stack"]
  if (property === "inspect") return ["util-inspect"]
  const declaration = node.parent.parent
  if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return []
  if (STREAM_NAMES.has(property) && isProcess(declaration.initializer, context)) return ["process-stream"]
  if (UTIL_INSPECTING_NAMES.has(property) && isUtil(declaration.initializer, context)) return ["util-inspect"]
  return []
}

function isStandardStreamWrite(node: ts.CallExpression): boolean {
  const callee = node.expression
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ""
  const first = node.arguments[0]
  return WRITE_CALLS.has(name) && first !== undefined && ts.isNumericLiteral(first) && ["1", "2"].includes(first.text)
}

function streamRules(node: ts.Node, context: FileContext): string[] {
  if (ts.isPropertyAccessExpression(node) && STREAM_NAMES.has(node.name.text)) {
    const parent = node.parent
    const writes = ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === "write"
    return isProcess(node.expression, context) || writes ? ["process-stream"] : []
  }
  if (ts.isElementAccessExpression(node) && isProcess(node.expression, context)) {
    const key = foldString(node.argumentExpression, context)
    return key !== undefined && STREAM_NAMES.has(key) ? ["process-stream"] : []
  }
  if (ts.isCallExpression(node) && isStandardStreamWrite(node)) return ["process-stream"]
  return []
}

function callRules(node: ts.Node): string[] {
  if (!ts.isCallExpression(node)) return []
  const loaded = moduleSpecifierOf(node)
  if (loaded !== undefined && loaded !== "node:console" && loaded !== "console") return moduleRules(loaded, [])
  return []
}

function utilAccessRules(node: ts.Node, context: FileContext): string[] {
  if (!ts.isPropertyAccessExpression(node) || !UTIL_INSPECTING_NAMES.has(node.name.text)) return []
  return isUtil(node.expression, context) ? ["util-inspect"] : []
}

function rulesFor(node: ts.Node, context: FileContext): string[] {
  const rules: string[] = [...streamRules(node, context), ...callRules(node), ...utilAccessRules(node, context)]
  if (isConsoleReference(node)) rules.push("console")
  if (isDynamicCode(node)) rules.push("dynamic-code")
  if (ts.isImportDeclaration(node)) rules.push(...importRules(node))
  if (ts.isBindingElement(node)) rules.push(...bindingRules(node, context))
  if (ts.isPropertyAccessExpression(node) && node.name.text === "inspect") rules.push("util-inspect")
  if (ts.isPropertyAccessExpression(node) && node.name.text === "stack") rules.push("stack")
  const literal = sensitiveStringRule(node, context)
  if (literal) rules.push(literal)
  return [...new Set(rules)]
}

function isExempt(file: string, rule: string, node: ts.Node): boolean {
  if (rule === "console" && ts.isStringLiteral(node) && CONSOLE_NAME_DEFINITIONS.has(file)) return true
  if (rule === "console") return CONSOLE_SINKS.has(file)
  if (rule === "process-stream") return STREAM_SINKS.has(file)
  if (rule === "stack") return STACK_READERS.has(file)
  return false
}

function findingsIn(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const context = collectContext(source)
  const findings: Finding[] = []
  const visit = (node: ts.Node): void => {
    for (const rule of rulesFor(node, context)) {
      if (isExempt(file, rule, node)) continue
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      findings.push({ file, line, rule, text: node.getText(source).slice(0, 80) })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return findings
}

describe("server logging guard (AST)", () => {
  it("scans a meaningful set of server sources including the boot path", () => {
    const sources = serverSources()
    expect(sources.length).toBeGreaterThan(300)
    expect(sources).toContain("server.js")
    expect(sources).toContain("scripts/startup.ts")
    expect(sources).toContain("scripts/vendor/platform-core/security/secret-scan.ts")
    expect(sources).toContain("src/hooks.server.ts")
  })

  it(
    "has no raw console, process stream, util.inspect or stack access outside the logging sinks",
    () => {
      const findings = serverSources().flatMap((file) => findingsIn(file, sourceTextOf(file)))
      expect(findings.map((finding) => `${finding.file}:${finding.line} [${finding.rule}] ${finding.text}`)).toEqual([])
    },
    WHOLE_TREE_SCAN_TIMEOUT_MS,
  )

  it("detects aliased and bracketed console, process stream, inspect and stack access", () => {
    const probe = [
      "console.error(e)",
      "const c = console; c.log(e)",
      'console["warn"](e)',
      "globalThis.console.info(e)",
      'globalThis["console"].debug(e)',
      "process.stderr.write(String(e))",
      'process["stdout"].write("x")',
      'import { inspect } from "node:util"',
      "util.inspect(e)",
      "const s = e.stack",
      'const s = e["stack"]',
      "const { stack } = e",
      "const { stack: trace } = e",
    ].join("\n")
    const rules = findingsIn("probe.ts", probe).map((finding) => `${finding.line}:${finding.rule}`)
    expect(rules).toEqual(
      expect.arrayContaining([
        "1:console",
        "2:console",
        "3:console",
        "4:console",
        "5:console",
        "6:process-stream",
        "7:process-stream",
        "8:util-inspect",
        "9:util-inspect",
        "10:stack",
        "11:stack",
        "12:stack",
        "13:stack",
      ]),
    )
  })

  it("detects reflective, imported, file-descriptor and computed-key evasion forms", () => {
    const probes: [string, string][] = [
      ['Reflect.get(globalThis, "console").error(e)', "console"],
      ['import { error } from "node:console"', "console"],
      ['import * as out from "console"', "console"],
      ["const { stderr } = process", "process-stream"],
      ["const { stdout: out } = globalThis.process", "process-stream"],
      ['import { stderr } from "node:process"', "process-stream"],
      ['import proc from "node:process"; proc.stderr.write("x")', "process-stream"],
      ['fs.writeSync(2, "boom")', "process-stream"],
      ['writeSync(1, "boom")', "process-stream"],
      ['fs.createWriteStream("/dev/stderr")', "process-stream"],
      ['eval("console.log(1)")', "dynamic-code"],
      ['const run = new Function("return 1")', "dynamic-code"],
      ['const run = Function("return 1")', "dynamic-code"],
      ['globalThis["con" + "sole"].log(e)', "console"],
      ["globalThis[`console`].log(e)", "console"],
      ['util["inspect"](e)', "util-inspect"],
      ['Object.getOwnPropertyDescriptor(e, "stack")', "stack"],
      ['const key = "st" + "ack"; e[key]', "stack"],
    ]
    for (const [source, rule] of probes) {
      expect({ source, rules: findingsIn("probe.ts", source).map((finding) => finding.rule) }).toEqual({
        source,
        rules: expect.arrayContaining([rule]),
      })
    }
  })

  it("detects dynamic imports, require calls, util.format and template-key evasion forms", () => {
    const probes: [string, string][] = [
      ['const c = await import("node:console")', "console"],
      ['const c = require("node:console")', "console"],
      ['const { inspect } = await import("node:util")', "util-inspect"],
      ['const { inspect: show } = require("util")', "util-inspect"],
      ['const { stderr } = await import("node:process")', "process-stream"],
      ['const { stdout } = require("process")', "process-stream"],
      ['import proc from "node:process"; const o = proc.stderr; o.write("x")', "process-stream"],
      ['import * as p from "node:process"; p.stdout.write("x")', "process-stream"],
      ['const p = process; p.stderr.write("x")', "process-stream"],
      ['const p = globalThis.process; const s = p["stdout"]', "process-stream"],
      ['const p = await import("node:process"); p.stderr', "process-stream"],
      ['fs.createWriteStream("/dev/fd/2")', "process-stream"],
      ['fs.openSync("/dev/fd/1", "w")', "process-stream"],
      ['util.format("%o", error)', "util-inspect"],
      ['import { format } from "node:util"; format("%s", e)', "util-inspect"],
      ['import * as u from "node:util"; u.format("%j", e)', "util-inspect"],
      ['const u = require("node:util"); u.formatWithOptions({}, "%O", e)', "util-inspect"],
      ['const k = "con"; globalThis[`${k}sole`]', "console"],
      ['globalThis[`${"con"}sole`].log(e)', "console"],
      ['e[`${"st"}ack`]', "stack"],
      ['import vm from "node:vm"', "dynamic-code"],
      ['const vm = await import("vm")', "dynamic-code"],
      ['require("node:vm").runInThisContext("1")', "dynamic-code"],
    ]
    for (const [source, rule] of probes) {
      expect({ source, rules: findingsIn("probe.ts", source).map((finding) => finding.rule) }).toEqual({
        source,
        rules: expect.arrayContaining([rule]),
      })
    }
  })

  it("detects default-import destructuring and Bun stream evasion forms", () => {
    const probes: [string, string][] = [
      ['const { default: u } = await import("node:util"); u.format("%o", e)', "util-inspect"],
      ['const { default: p } = await import("node:process"); p.stderr.write("x")', "process-stream"],
      ['import * as u from "node:util"; const f = u.format; f("%o", e)', "util-inspect"],
      ['const u = require("util"); const { formatWithOptions: f } = u', "util-inspect"],
      ["Bun.stdout", "process-stream"],
      ['Bun.write(Bun.stderr, "x")', "process-stream"],
      ['Bun["stdout"]', "process-stream"],
      ["const { stderr } = Bun", "process-stream"],
      ["const b = Bun; b.stderr", "process-stream"],
    ]
    for (const [source, rule] of probes) {
      expect({ source, rules: findingsIn("probe.ts", source).map((finding) => finding.rule) }).toEqual({
        source,
        rules: expect.arrayContaining([rule]),
      })
    }
  })

  it("allows a member that is only named eval, such as a Redis client's script command", () => {
    const probes = [
      "interface Client { eval(script: string): Promise<number> }",
      "const client = { async eval(script: string) { return script.length } }",
      "class Client { eval(script: string) { return script } }",
      "const client = { eval: (script: string) => script }",
      'await redis.eval("return 1", 0)',
    ]
    for (const source of probes) {
      expect({ source, rules: findingsIn("probe.ts", source).map((finding) => finding.rule) }).toEqual({
        source,
        rules: [],
      })
    }
    expect(findingsIn("probe.ts", 'const run = { eval }; run.eval("1")').map((finding) => finding.rule)).toContain(
      "dynamic-code",
    )
  })

  it("scans the key expression of an each block", () => {
    const svelte = "{#each rows as row (row.error.stack)}<p>{row.id}</p>{/each}"
    expect(findingsIn("probe.svelte", extractScripts(svelte)).map((finding) => finding.rule)).toContain("stack")
  })

  it("scans JavaScript expressions in Svelte markup, including event handlers and blocks", () => {
    const svelte = [
      "<script>let items = []</script>",
      "<button onclick={() => console.error('x')}>A</button>",
      "<button on:click={(event) => process.stderr.write('y')}>B</button>",
      "{#if items.length > 0 && globalThis['console']}<p>{items[0].stack}</p>{/if}",
      '{#each items as item (item.id)}<span title="a {util.inspect(item)} b">{item.name}</span>{/each}',
      "{@html eval('1')}",
      "<style>.a { color: red; }</style>",
    ].join("\n")
    const rules = findingsIn("probe.svelte", extractScripts(svelte)).map((finding) => finding.rule)
    expect(rules).toEqual(
      expect.arrayContaining(["console", "process-stream", "stack", "util-inspect", "dynamic-code"]),
    )
  })

  it("does not flag ordinary markup text, CSS or unrelated format and vm-like names", () => {
    const svelte = ["<p>Admin console {count} items</p>", "<style>.stack { display: flex; }</style>"].join("\n")
    expect(findingsIn("benign.svelte", extractScripts(svelte))).toEqual([])
    const benign = ['const label = date.format("YYYY")', 'const vmName = "vm"', "const formatted = format(value)"].join(
      "\n",
    )
    expect(findingsIn("benign.ts", benign)).toEqual([])
  })

  it("scans Svelte instance scripts rendered during SSR and every src/lib TypeScript module", () => {
    const sources = serverSources()
    expect(sources).toContain("src/routes/+layout.svelte")
    expect(sources).toContain("src/lib/components/mcp-servers/mcp-server-deletion-outcome.ts")
    const svelte = [
      '<script lang="ts">',
      "  const failed = () => console.warn('x')",
      "</script>",
      "<p>console</p>",
    ].join("\n")
    expect(findingsIn("probe.svelte", extractScripts(svelte)).map((finding) => finding.rule)).toEqual(["console"])
  })

  it("allows the console subject space name only where the subject space module defines it", () => {
    const definition = 'export const CONSOLE_SUBJECT_SPACE = "console" satisfies SubjectSpace'
    expect(findingsIn("src/lib/server/subject-space.ts", definition)).toEqual([])
    expect(findingsIn("src/lib/server/subject-space.ts", "console.log(e)").map((finding) => finding.rule)).toEqual([
      "console",
    ])
    expect(findingsIn("src/lib/server/other.ts", definition).map((finding) => finding.rule)).toEqual(["console"])
  })

  it("does not flag property names or object keys that merely spell console or stack", () => {
    const benign = [
      'const labels = { console: "Admin console" }',
      "const shape = { stack: [] }",
      'const quoted = { "stack": 1 }',
      'item.consoleUrl = "x"',
      'type Layout = "stack" | "grid"',
      'const { stdout } = await execFileAsync("git", ["status"])',
      "child.stdout.on('data', onData)",
      'fs.writeSync(fd, "x")',
    ].join("\n")
    expect(findingsIn("benign.ts", benign)).toEqual([])
  })
})
