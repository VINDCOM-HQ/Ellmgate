import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { isUnderMarkedDirectory, markedDirectories } from "../../../../scripts/community/exclude-marker"

export type SpanLike = { readonly type: string; readonly start: number; readonly end: number }
export type Scanner = (text: string) => readonly SpanLike[]

export interface AllowlistEntry {
  readonly pattern: string
  readonly reason: string
  readonly enterpriseOnly?: boolean
}

export interface CorpusFinding {
  readonly file: string
  readonly line: number
  readonly rule: string
  readonly excerpt: string
}

const CORPUS_FILE =
  /\.(?:ts|tsx|svelte|rs|ya?ml|toml|json|sql|md)$|(?:^|\/)Dockerfile[^/]*$|(?:^|\/)docker-compose[^/]*$/
const MARKDOWN_FENCE = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm
const MAX_EXCERPT = 140

export function repositoryRoot(start: string): string {
  let current = start
  while (!existsSync(join(current, ".git"))) {
    const parent = dirname(current)
    if (parent === current) throw new Error("repository root not found")
    current = parent
  }
  return current
}

function trackedFiles(root: string): string[] {
  const listed = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (listed.status !== 0) throw new Error("git ls-files failed")
  return listed.stdout.split("\0").filter((path) => path.length > 0)
}

export function trackedCorpusFiles(root: string): string[] {
  return trackedFiles(root)
    .filter((path) => CORPUS_FILE.test(path))
    .sort()
}

export function communityCorpusFiles(root: string): string[] {
  const tracked = trackedFiles(root)
  const marked = markedDirectories(tracked)
  return tracked
    .filter((path) => CORPUS_FILE.test(path) && !isUnderMarkedDirectory(path, marked))
    .sort()
}

export function corpusText(path: string, raw: string): string {
  if (!path.endsWith(".md")) return raw
  return [...raw.matchAll(MARKDOWN_FENCE)].map((match) => match[2] ?? "").join("\n")
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*"),
    )
    .join(".*")
  return new RegExp(`^${escaped}$`)
}

export function isStaleAllowlistEntry(
  entry: AllowlistEntry,
  text: string | undefined,
  findings: (text: string) => number,
): boolean {
  if (text === undefined) return entry.enterpriseOnly !== true
  return findings(text) === 0
}

export function allowlistMatcher(entries: readonly AllowlistEntry[]): (path: string) => AllowlistEntry | undefined {
  const compiled = entries.map((entry) => ({ entry, regex: globToRegExp(entry.pattern) }))
  return (path) => compiled.find(({ regex }) => regex.test(path))?.entry
}

function lineOf(text: string, offset: number): number {
  let line = 1
  for (let index = text.indexOf("\n"); index !== -1 && index < offset; index = text.indexOf("\n", index + 1)) line += 1
  return line
}

function excerptAt(text: string, offset: number): string {
  const start = text.lastIndexOf("\n", offset) + 1
  const end = text.indexOf("\n", offset)
  return text
    .slice(start, end === -1 ? text.length : end)
    .trim()
    .slice(0, MAX_EXCERPT)
}

export function readCorpusText(root: string, path: string): string | undefined {
  try {
    return corpusText(path, readFileSync(join(root, path), "utf8"))
  } catch {
    return undefined
  }
}

export function scanCorpus(
  root: string,
  files: readonly string[],
  scan: Scanner,
  isAllowed: (path: string) => boolean,
): CorpusFinding[] {
  return files
    .filter((file) => !isAllowed(file))
    .flatMap((file) => {
      const text = readCorpusText(root, file)
      if (text === undefined) return []
      return scan(text).map((span) => ({
        file,
        line: lineOf(text, span.start),
        rule: span.type,
        excerpt: excerptAt(text, span.start),
      }))
    })
}
