import { readdirSync, readFileSync, statSync } from "node:fs"
import { extname, join, relative, sep } from "node:path"

export const OPENSSL_CLI_SCAN_SELF_TEST = "src/testing/openssl-cli-scan.test.ts"

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".svelte"])
const SHELL_EXTENSIONS = new Set([".sh", ".bash"])
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".svelte-kit", "dist", "build", "target", ".turbo", "coverage"])

const CODE_SPAWN_PATTERNS: readonly RegExp[] = [/(["'`])openssl\1/, /(["'`])openssl\s[^"'`]*\1/, /\$`\s*openssl\b/]

const SHELL_SPAWN_PATTERNS: readonly RegExp[] = [/^\s*(?:sudo\s+)?openssl\s/, /\$\(\s*openssl\b/, /`\s*openssl\b/]

export type OpensslCliSpawn = {
  readonly file: string
  readonly line: number
  readonly text: string
}

export type OpensslCliScanOptions = {
  readonly exclude?: readonly string[]
}

function toPosix(path: string): string {
  return path.split(sep).join("/")
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return SKIPPED_DIRECTORIES.has(entry) ? [] : sourceFiles(full)
    const extension = extname(entry)
    return CODE_EXTENSIONS.has(extension) || SHELL_EXTENSIONS.has(extension) ? [full] : []
  })
}

function patternsFor(file: string): readonly RegExp[] {
  return SHELL_EXTENSIONS.has(extname(file)) ? SHELL_SPAWN_PATTERNS : CODE_SPAWN_PATTERNS
}

export function findOpensslCliSpawns(root: string, options: OpensslCliScanOptions = {}): OpensslCliSpawn[] {
  const excluded = new Set(options.exclude ?? [])
  return sourceFiles(root)
    .map((full) => ({ full, file: toPosix(relative(root, full)) }))
    .filter(({ file }) => !excluded.has(file))
    .sort((left, right) => left.file.localeCompare(right.file))
    .flatMap(({ full, file }) => {
      const patterns = patternsFor(full)
      return readFileSync(full, "utf8")
        .split(/\r?\n/)
        .flatMap((text, index) =>
          patterns.some((pattern) => pattern.test(text)) ? [{ file, line: index + 1, text: text.trim() }] : [],
        )
    })
}
