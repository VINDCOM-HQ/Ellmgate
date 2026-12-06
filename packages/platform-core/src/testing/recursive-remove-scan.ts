import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { extname, join, relative, sep } from "node:path"
import { findRecursiveRemovalLines } from "./recursive-remove-ast"

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".svelte"])
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".svelte-kit", "dist", "build", "target", ".turbo", "coverage"])
const MAY_REMOVE = /\brm(?:dir)?(?:Sync)?\b|Remove-Item|\b(?:rd|rmdir)\s+\/s|\bfs\b|fs\/promises|fs-extra|rimraf/i

export type RawRecursiveRemoval = {
  readonly file: string
  readonly line: number
  readonly text: string
}

export type RecursiveRemoveScanOptions = {
  readonly exclude?: readonly string[]
}

function toPosix(path: string): string {
  return path.split(sep).join("/")
}

function isCodeFile(path: string): boolean {
  return CODE_EXTENSIONS.has(extname(path))
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return SKIPPED_DIRECTORIES.has(entry) ? [] : sourceFiles(full)
    return isCodeFile(entry) ? [full] : []
  })
}

function removalsIn(file: string, source: string): RawRecursiveRemoval[] {
  if (!MAY_REMOVE.test(source)) return []
  return findRecursiveRemovalLines(file, source).map(({ line, text }) => ({ file, line, text }))
}

function scan(
  entries: readonly { full: string; file: string }[],
  excluded: ReadonlySet<string>,
): RawRecursiveRemoval[] {
  return entries
    .filter(({ file }) => !excluded.has(file))
    .toSorted((left, right) => left.file.localeCompare(right.file))
    .flatMap(({ full, file }) => removalsIn(file, readFileSync(full, "utf8")))
}

export function findRawRecursiveRemovals(
  root: string,
  options: RecursiveRemoveScanOptions = {},
): RawRecursiveRemoval[] {
  const entries = sourceFiles(root).map((full) => ({ full, file: toPosix(relative(root, full)) }))
  return scan(entries, new Set(options.exclude ?? []))
}

export function findRawRecursiveRemovalsInFiles(
  root: string,
  files: readonly string[],
  options: RecursiveRemoveScanOptions = {},
): RawRecursiveRemoval[] {
  const entries = files
    .map(toPosix)
    .filter(isCodeFile)
    .map((file) => ({ full: join(root, file), file }))
    .filter(({ full }) => existsSync(full))
  return scan(entries, new Set(options.exclude ?? []))
}
