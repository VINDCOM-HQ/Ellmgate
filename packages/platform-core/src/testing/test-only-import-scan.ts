import { readdirSync, readFileSync, statSync } from "node:fs"
import { extname, join, posix, relative, sep } from "node:path"

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".svelte"])
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".svelte-kit",
  "dist",
  "build",
  "target",
  ".turbo",
  "coverage",
  ".git",
])
const TEST_DIRECTORIES = new Set(["test", "tests", "e2e", "__tests__", "qualification"])
const TEST_FILE =
  /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$|\.test-(?:support|fixture)\.[cm]?[jt]s$|(?:^|\/)test-setup\.[cm]?[jt]s$/
const TEST_ONLY_FILES = new Set(["desktop/ui/script/e2e-local.ts"])
const TEST_ONLY_PACKAGES = ["control-conformance/"] as const
const TESTING_MODULE_ROOT = "platform-core/src/testing/"
const PACKAGE_TESTING_IMPORT = /(?:^|\/)platform-core\/testing\//
const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bexport\s+\*\s+from\s*)["']([^"']+)["']/g

export type TestingModuleImport = {
  readonly file: string
  readonly line: number
  readonly specifier: string
}

function toPosix(path: string): string {
  return path.split(sep).join("/")
}

export function isTestOnlySource(posixPath: string): boolean {
  if (TEST_FILE.test(posixPath) || TEST_ONLY_FILES.has(posixPath)) return true
  if (TEST_ONLY_PACKAGES.some((root) => posixPath.startsWith(root))) return true
  if (posixPath.includes(TESTING_MODULE_ROOT)) return true
  return posixPath.split("/").some((segment) => TEST_DIRECTORIES.has(segment))
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return SKIPPED_DIRECTORIES.has(entry) ? [] : sourceFiles(full)
    return SOURCE_EXTENSIONS.has(extname(entry)) ? [full] : []
  })
}

function reachesTestingModule(file: string, specifier: string): boolean {
  if (PACKAGE_TESTING_IMPORT.test(specifier)) return true
  if (!specifier.startsWith(".")) return false
  return posix.join(posix.dirname(file), specifier).includes(TESTING_MODULE_ROOT)
}

export function findProductionImportsOfTestingModules(root: string): TestingModuleImport[] {
  return sourceFiles(root)
    .map((full) => ({ full, file: toPosix(relative(root, full)) }))
    .filter(({ file }) => !isTestOnlySource(file))
    .sort((left, right) => left.file.localeCompare(right.file))
    .flatMap(({ full, file }) =>
      readFileSync(full, "utf8")
        .split(/\r?\n/)
        .flatMap((text, index) =>
          [...text.matchAll(IMPORT_SPECIFIER)]
            .map((match) => match[1] ?? "")
            .filter((specifier) => reachesTestingModule(file, specifier))
            .map((specifier) => ({ file, line: index + 1, specifier })),
        ),
    )
}
