import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import ts from "typescript"

const PACKAGE_DIR = join(import.meta.dir, "..", "..", "..")
const ROUTES_DIR = join(PACKAGE_DIR, "src", "routes")
const WHOLE_TREE_SCAN_TIMEOUT_MS = 60_000

const PAGE_OPTIONS = ["prerender", "trailingSlash", "config"]
const ALLOWED_EXPORTS: Readonly<Record<string, ReadonlySet<string>>> = {
  "+server.ts": new Set([
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
    "HEAD",
    "fallback",
    "entries",
    ...PAGE_OPTIONS,
  ]),
  "+page.server.ts": new Set(["load", "actions", "ssr", "csr", "entries", ...PAGE_OPTIONS]),
  "+layout.server.ts": new Set(["load", "ssr", "csr", ...PAGE_OPTIONS]),
  "+page.ts": new Set(["load", "ssr", "csr", "entries", ...PAGE_OPTIONS]),
  "+layout.ts": new Set(["load", "ssr", "csr", ...PAGE_OPTIONS]),
}

type Finding = { readonly file: string; readonly name: string }

function routeFiles(dir: string): readonly string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return routeFiles(path)
    return entry in ALLOWED_EXPORTS ? [path] : []
  })
}

function isTypeOnly(statement: ts.Statement): boolean {
  return ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)
}

function hasExportModifier(statement: ts.Statement): boolean {
  return (
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  )
}

function declaredNames(statement: ts.Statement): readonly string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
    )
  }
  if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
    return [statement.name.text]
  }
  if (ts.isEnumDeclaration(statement)) return [statement.name.text]
  return []
}

function namedExports(statement: ts.ExportDeclaration): readonly string[] {
  if (statement.isTypeOnly || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) return []
  return statement.exportClause.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text)
}

function runtimeExports(source: ts.SourceFile): readonly string[] {
  return source.statements.flatMap((statement) => {
    if (ts.isExportDeclaration(statement)) return namedExports(statement)
    if (ts.isExportAssignment(statement)) return ["default"]
    if (isTypeOnly(statement) || !hasExportModifier(statement)) return []
    return declaredNames(statement)
  })
}

function invalidExports(path: string): readonly Finding[] {
  const kind = path.split(sep).at(-1) ?? ""
  const allowed = ALLOWED_EXPORTS[kind] ?? new Set<string>()
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)
  const file = relative(PACKAGE_DIR, path).split(sep).join("/")
  return runtimeExports(source)
    .filter((name) => !allowed.has(name) && !name.startsWith("_"))
    .map((name) => ({ file, name }))
}

describe("SvelteKit route module exports", () => {
  it(
    "exports only names SvelteKit accepts from route modules",
    () => {
      const findings = routeFiles(ROUTES_DIR).flatMap(invalidExports)
      expect(findings).toEqual([])
    },
    WHOLE_TREE_SCAN_TIMEOUT_MS,
  )

  it("flags a non-handler constant exported from a server route", () => {
    const source = ts.createSourceFile(
      "+server.ts",
      "export const LIMIT = 5\nexport type Row = { id: string }\nexport const GET = () => null\n",
      ts.ScriptTarget.Latest,
      true,
    )
    expect(runtimeExports(source)).toEqual(["LIMIT", "GET"])
  })
})
