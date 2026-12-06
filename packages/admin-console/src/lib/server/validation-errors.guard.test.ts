import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import ts from "typescript"

const PACKAGE_DIR = join(import.meta.dir, "..", "..", "..")
const SCANNED_TREES = [
  join(PACKAGE_DIR, "src", "lib"),
  join(PACKAGE_DIR, "src", "routes", "api"),
  join(PACKAGE_DIR, "src", "routes", "internal"),
]
const ERROR_CODE = /^[a-z][a-z0-9_]*$/
const TEST_FILE = /\.(test|test-support|test-fixture)\.ts$/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return path.endsWith(".ts") && !TEST_FILE.test(path) ? [path] : []
  })
}

function isStatus400(node: ts.Expression | undefined): boolean {
  return node !== undefined && ts.isNumericLiteral(node) && node.text === "400"
}

function isCodeLiteral(node: ts.Expression | undefined): boolean {
  return node !== undefined && ts.isStringLiteralLike(node) && ERROR_CODE.test(node.text)
}

function adHocApiError(node: ts.NewExpression): boolean {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "ApiError") return false
  const [status, message, code] = node.arguments ?? []
  if (!isStatus400(status)) return false
  if (code === undefined) return !isCodeLiteral(message)
  return ts.isStringLiteralLike(code) && code.text === "invalid_request"
}

function adHocErrorResponse(node: ts.CallExpression): boolean {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "apiErrorResponse") return false
  const [init] = node.arguments
  if (!init || !ts.isObjectLiteralExpression(init)) return false
  const property = (name: string) =>
    init.properties.find(
      (entry): entry is ts.PropertyAssignment =>
        ts.isPropertyAssignment(entry) && ts.isIdentifier(entry.name) && entry.name.text === name,
    )
  const status = property("status")
  if (!status || !isStatus400(status.initializer)) return false
  const code = property("code")
  return code === undefined || (ts.isStringLiteralLike(code.initializer) && code.initializer.text === "invalid_request")
}

function violations(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isNewExpression(node) && adHocApiError(node)) || (ts.isCallExpression(node) && adHocErrorResponse(node))) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
      found.push(`${relative(PACKAGE_DIR, path).split(sep).join("/")}:${line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe("console validation errors", () => {
  it("go through parseBody, parseInput, validationError or a specific error code", () => {
    const found = SCANNED_TREES.flatMap(sourceFiles).flatMap(violations)
    expect(found).toEqual([])
  })

  it("would flag an ad-hoc 400 with free text", () => {
    const sample = ts.createSourceFile(
      "sample.ts",
      'throw new ApiError(400, "Invalid group")',
      ts.ScriptTarget.Latest,
      true,
    )
    const flagged: boolean[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node)) flagged.push(adHocApiError(node))
      ts.forEachChild(node, visit)
    }
    visit(sample)
    expect(flagged).toEqual([true])
  })
})
