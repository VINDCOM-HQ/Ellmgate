import ts from "typescript"

export const REMOVAL_FUNCTIONS: ReadonlySet<string> = new Set(["rm", "rmSync", "rmdir", "rmdirSync"])
const FS_MODULES = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises"])
const FS_EXTRA_REMOVALS: ReadonlySet<string> = new Set([
  "remove",
  "removeSync",
  "emptyDir",
  "emptyDirSync",
  "emptydir",
  "emptydirSync",
])
const RIMRAF_REMOVALS: ReadonlySet<string> = new Set([
  "rimraf",
  "rimrafSync",
  "sync",
  "native",
  "nativeSync",
  "manual",
  "manualSync",
  "windows",
  "windowsSync",
  "posix",
  "posixSync",
  "moveRemove",
  "moveRemoveSync",
])
const ALWAYS_RECURSIVE_MODULES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["fs-extra", FS_EXTRA_REMOVALS],
  ["fs-extra/esm", FS_EXTRA_REMOVALS],
  ["rimraf", RIMRAF_REMOVALS],
])
const CALLABLE_DEFAULT_MODULES = new Set(["rimraf"])

export type RemovalBindings = {
  readonly fsAliases: Map<string, string>
  readonly alwaysFunctions: Set<string>
  readonly alwaysNamespaces: Map<string, ReadonlySet<string>>
}

export function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node
}

function moduleName(node: ts.Expression | undefined): string | undefined {
  if (node === undefined) return undefined
  const inner = ts.isAwaitExpression(node) ? unwrap(node.expression) : unwrap(node)
  if (!ts.isCallExpression(inner)) return undefined
  const isLoader =
    inner.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(inner.expression) && inner.expression.text === "require")
  const first = inner.arguments[0]
  return isLoader && first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined
}

function addModuleNamespace(bindings: RemovalBindings, local: string, module: string): void {
  const members = ALWAYS_RECURSIVE_MODULES.get(module)
  if (members === undefined) return
  bindings.alwaysNamespaces.set(local, members)
  if (CALLABLE_DEFAULT_MODULES.has(module)) bindings.alwaysFunctions.add(local)
}

function addModuleMember(bindings: RemovalBindings, local: string, original: string, module: string): void {
  if (FS_MODULES.has(module)) bindings.fsAliases.set(local, original)
  if (ALWAYS_RECURSIVE_MODULES.get(module)?.has(original)) bindings.alwaysFunctions.add(local)
}

function collectImport(bindings: RemovalBindings, node: ts.ImportDeclaration): void {
  if (!ts.isStringLiteral(node.moduleSpecifier)) return
  const module = node.moduleSpecifier.text
  const clause = node.importClause
  if (clause?.name) addModuleNamespace(bindings, clause.name.text, module)
  const named = clause?.namedBindings
  if (named && ts.isNamespaceImport(named)) addModuleNamespace(bindings, named.name.text, module)
  if (named && ts.isNamedImports(named)) {
    for (const element of named.elements) {
      addModuleMember(bindings, element.name.text, (element.propertyName ?? element.name).text, module)
    }
  }
}

function removalMember(
  bindings: RemovalBindings,
  node: ts.Expression,
): { kind: "fs" | "always"; name: string } | undefined {
  const inner = unwrap(node)
  if (ts.isIdentifier(inner)) {
    if (bindings.alwaysFunctions.has(inner.text)) return { kind: "always", name: inner.text }
    const resolved = bindings.fsAliases.get(inner.text) ?? inner.text
    return REMOVAL_FUNCTIONS.has(resolved) ? { kind: "fs", name: resolved } : undefined
  }
  if (ts.isPropertyAccessExpression(inner)) {
    const owner = unwrap(inner.expression)
    const members = ts.isIdentifier(owner) ? bindings.alwaysNamespaces.get(owner.text) : undefined
    if (members?.has(inner.name.text)) return { kind: "always", name: inner.name.text }
    return REMOVAL_FUNCTIONS.has(inner.name.text) ? { kind: "fs", name: inner.name.text } : undefined
  }
  if (ts.isElementAccessExpression(inner) && ts.isStringLiteralLike(inner.argumentExpression)) {
    const name = inner.argumentExpression.text
    return REMOVAL_FUNCTIONS.has(name) ? { kind: "fs", name } : undefined
  }
  return undefined
}

function collectBindingPattern(bindings: RemovalBindings, pattern: ts.ObjectBindingPattern, from: ts.Expression): void {
  const owner = unwrap(from)
  const namespace = ts.isIdentifier(owner) ? bindings.alwaysNamespaces.get(owner.text) : undefined
  for (const element of pattern.elements) {
    const original = element.propertyName ?? element.name
    if (!ts.isIdentifier(element.name) || !ts.isIdentifier(original)) continue
    if (namespace?.has(original.text)) bindings.alwaysFunctions.add(element.name.text)
    if (REMOVAL_FUNCTIONS.has(original.text)) bindings.fsAliases.set(element.name.text, original.text)
  }
}

function collectVariable(bindings: RemovalBindings, node: ts.VariableDeclaration): void {
  const initializer = node.initializer
  if (initializer === undefined) return
  const loaded = moduleName(initializer)
  if (loaded !== undefined) {
    if (ts.isIdentifier(node.name)) addModuleNamespace(bindings, node.name.text, loaded)
    if (ts.isObjectBindingPattern(node.name)) {
      for (const element of node.name.elements) {
        const original = element.propertyName ?? element.name
        if (ts.isIdentifier(element.name) && ts.isIdentifier(original)) {
          addModuleMember(bindings, element.name.text, original.text, loaded)
        }
      }
    }
    return
  }
  if (ts.isObjectBindingPattern(node.name)) {
    collectBindingPattern(bindings, node.name, initializer)
    return
  }
  if (!ts.isIdentifier(node.name)) return
  const member = removalMember(bindings, initializer)
  if (member?.kind === "always") bindings.alwaysFunctions.add(node.name.text)
  if (member?.kind === "fs") bindings.fsAliases.set(node.name.text, member.name)
}

export function collectRemovalBindings(source: ts.SourceFile): RemovalBindings {
  const bindings: RemovalBindings = { fsAliases: new Map(), alwaysFunctions: new Set(), alwaysNamespaces: new Map() }
  const visitImports = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) collectImport(bindings, node)
    ts.forEachChild(node, visitImports)
  }
  const visitVariables = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) collectVariable(bindings, node)
    ts.forEachChild(node, visitVariables)
  }
  visitImports(source)
  visitVariables(source)
  return bindings
}

export function removalKind(bindings: RemovalBindings, callee: ts.Expression): "fs" | "always" | undefined {
  return removalMember(bindings, callee)?.kind
}
