import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { exclusionReason, listRepositoryFiles, markedDirectories, readExcludePaths } from "./check-doc-links.ts"

export type PathIssue = {
  file: string
  line: number
  token: string
  kind: "missing" | "excluded"
  detail: string
}

export type AllowEntry = { file: string; path: string; reason: string }

export type PathCheckInput = {
  files: readonly string[]
  excludePaths: readonly string[]
  read: (path: string) => string
  allow?: readonly AllowEntry[]
}

export type PathCheckResult = {
  documents: number
  pathsChecked: number
  issues: PathIssue[]
}

const ROOTED = /^(packages|scripts|script|docs|sdks|\.github|ee|config-packs|docker|assets|themes)\/\S+$/
const HISTORY = /\b(removed|deleted|retired|no longer|was moved|moved (?:from|to|out)|renamed|replaced|formerly|former|legacy|gone|graveyard|used to)\b/i

export const DOC_PATH_ALLOWLIST: readonly AllowEntry[] = [
  {
    file: "docs/architecture/local-session-security.md",
    path: "packages/admin-console/.env",
    reason: "the page tells operators to create this local file; it is never committed",
  },
]

const PACKAGE_RELATIVE = /^(scripts|script|assets|src|test|tests|migrations)\//
const GENERATED = /(^|\/)(\.env|target|dist|node_modules|\.cargo\/config\.toml)(\/|$)/

export function packageRoots(files: readonly string[]): string[] {
  return [
    ...new Set(
      files
        .filter((path) => /^(packages\/[^/]+(?:\/crates\/[^/]+)?|packages\/sdk\/js|sdks\/[^/]+)\/(package\.json|Cargo\.toml)$/.test(path))
        .map((path) => posix.dirname(path)),
    ),
  ]
}

function resolvesInsideAPackage(path: string, roots: readonly string[], known: (candidate: string) => boolean): boolean {
  if (!PACKAGE_RELATIVE.test(path)) return false
  return roots.some((root) => known(`${root}/${path}`))
}

export function isDocumentPath(path: string): boolean {
  if (!/\.mdx?$/i.test(path)) return false
  if (/^(README|DEVELOPMENT|CONTRIBUTING|SECURITY|MIGRATION|CLAUDE|AGENTS|SUPPORT|CHANGELOG)\.md$/.test(path)) return true
  if (path.startsWith("docs/")) return true
  if (path.startsWith("packages/webdocs/src/content/")) return true
  return /^(packages\/[^/]+|sdks\/[^/]+)\/(README|AGENTS)\.md$/.test(path)
}

export function cleanPathToken(token: string): string | null {
  const trimmed = token.trim().replace(/^\.\//, "")
  if (!ROOTED.test(trimmed)) return null
  const cleaned = trimmed
    .replace(/[#].*$/, "")
    .replace(/:\d+(?:[-:,]\d+)*$/, "")
    .replace(/\/\*\*?.*$/, "")
    .replace(/\/+$/, "")
  if (/[*{}<>$[\]|()]/.test(cleaned) || cleaned.includes("...")) return null
  return cleaned.length > 0 ? cleaned : null
}

export type PathToken = { line: number; token: string; path: string; history: boolean }

export function extractPathTokens(text: string): PathToken[] {
  const tokens: PathToken[] = []
  let fence: string | null = null
  text.split(/\r?\n/).forEach((raw, index) => {
    const marker = /^\s*(```+|~~~+)/.exec(raw)
    if (marker) {
      const kind = (marker[1] ?? "").slice(0, 3)
      fence = fence === null ? kind : kind === fence ? null : fence
      return
    }
    if (fence !== null) return
    const prose = raw.replace(/`[^`\n]*`/g, " ")
    const history = HISTORY.test(prose) || /~~[^~]+~~/.test(raw)
    for (const match of raw.matchAll(/`([^`\n]+)`/g)) {
      const path = cleanPathToken(match[1] ?? "")
      if (path) tokens.push({ line: index + 1, token: match[1] ?? "", path, history })
    }
  })
  return tokens
}

function ancestorDirectories(files: readonly string[]): Set<string> {
  const dirs = new Set<string>()
  for (const file of files) {
    let dir = posix.dirname(file)
    while (dir !== "." && dir !== "") {
      dirs.add(dir)
      dir = posix.dirname(dir)
    }
  }
  return dirs
}

export function findPathIssues(input: PathCheckInput): PathCheckResult {
  const marked = markedDirectories(input.files)
  const community = input.files.filter((path) => exclusionReason(path, input.excludePaths, marked) === null)
  const communityFiles = new Set(community)
  const communityDirs = ancestorDirectories(community)
  const allow = input.allow ?? DOC_PATH_ALLOWLIST
  const documents = community.filter(isDocumentPath)
  const roots = packageRoots(community)
  const found = documents.flatMap((file) => extractPathTokens(input.read(file)).map((token) => ({ file, ...token })))
  const issues = found.flatMap((entry): PathIssue[] => {
    if (allow.some((allowed) => allowed.file === entry.file && allowed.path === entry.path)) return []
    const reason = exclusionReason(entry.path, input.excludePaths, marked)
    if (reason) {
      return [{ file: entry.file, line: entry.line, token: entry.token, kind: "excluded", detail: `${entry.path} (${reason})` }]
    }
    const known = (candidate: string) => communityFiles.has(candidate) || communityDirs.has(candidate)
    if (known(entry.path) || entry.history || GENERATED.test(entry.path)) return []
    if (resolvesInsideAPackage(entry.path, roots, known)) return []
    return [{ file: entry.file, line: entry.line, token: entry.token, kind: "missing", detail: entry.path }]
  })
  return { documents: documents.length, pathsChecked: found.length, issues }
}

export function runCli(root: string, args: readonly string[]): number {
  const trackedOnly = args.includes("--tracked-only")
  const result = findPathIssues({
    files: listRepositoryFiles(root, trackedOnly),
    excludePaths: readExcludePaths(root),
    read: (path) => readFileSync(join(root, path), "utf8"),
  })
  const summary = `check-doc-paths: ${result.documents} documents, ${result.pathsChecked} repository paths, ${result.issues.length} issues\n`
  if (result.issues.length === 0) {
    process.stdout.write(summary)
    return 0
  }
  process.stderr.write(summary)
  for (const issue of result.issues) {
    process.stderr.write(`  ${issue.file}:${issue.line} [${issue.kind}] ${issue.token} -> ${issue.detail}\n`)
  }
  return 1
}

if (import.meta.main) {
  process.exit(runCli(join(import.meta.dir, ".."), process.argv.slice(2)))
}
