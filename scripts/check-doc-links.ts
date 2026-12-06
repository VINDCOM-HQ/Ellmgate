import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, posix } from "node:path"

export type LinkIssue = {
  file: string
  line: number
  target: string
  kind: string
  detail: string
}

export type LinkCheckInput = {
  files: readonly string[]
  excludePaths: readonly string[]
  read: (path: string) => string
  exists: (path: string) => boolean
}

export type LinkCheckResult = {
  communityFiles: number
  markdownFiles: number
  linksChecked: number
  issues: LinkIssue[]
}

const MARKER = ".community-exclude"
const WEBDOCS_ROOT = "packages/webdocs/"
const WEBDOCS_CONTENT = "packages/webdocs/src/content/docs"
const WEBDOCS_PUBLIC = "packages/webdocs/public"
const SITE_ROOTS: readonly { prefix: string; base: string; extensions: readonly string[] }[] = [
  { prefix: "packages/admin-console/static/", base: "packages/admin-console/static", extensions: [""] },
  { prefix: "packages/docs/", base: "packages/docs", extensions: ["", ".mdx", ".md"] },
]

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*~]/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-")
}

function fenceToggle(line: string): string | null {
  const match = /^\s*(```+|~~~+)/.exec(line)
  return match ? (match[1] ?? "").slice(0, 3) : null
}

export function collectAnchors(text: string): Set<string> {
  const anchors = new Set<string>()
  const counts = new Map<string, number>()
  let fence: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const marker = fenceToggle(line)
    if (marker !== null) {
      fence = fence === null ? marker : marker === fence ? null : fence
      continue
    }
    if (fence !== null) continue
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) {
      const base = slugifyHeading(heading[1] ?? "")
      const seen = counts.get(base) ?? 0
      anchors.add(seen === 0 ? base : `${base}-${seen}`)
      counts.set(base, seen + 1)
    }
    for (const named of line.matchAll(/<a\s+(?:name|id)=["']([^"']+)["']/gi)) anchors.add((named[1] ?? "").toLowerCase())
  }
  return anchors
}

export type ExtractedLink = { line: number; target: string }

function blankInlineCode(line: string): string {
  return line.replace(/`[^`]*`/g, (code) => " ".repeat(code.length))
}

function linksOnLine(line: string): string[] {
  const inline = [...line.matchAll(/!?\[(?:[^[\]]|\[[^\]]*\])*\]\(\s*(<[^>]*>|[^)\s]+(?:\s+"[^"]*")?)\s*\)/g)].map(
    (match) => match[1] ?? "",
  )
  const reference = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/.exec(line)
  const html = [...line.matchAll(/<(?:img|a|source)\s[^>]*?(?:src|href|srcset)\s*=\s*["']([^"']+)["']/gi)].map(
    (match) => {
      const value = match[1] ?? ""
      return /srcset\s*=/i.test(match[0] ?? "") ? (value.split(/\s+/)[0] ?? "") : `<${value}>`
    },
  )
  return [...inline, ...(reference ? [reference[1] ?? ""] : []), ...html]
}

export function extractLinks(text: string): ExtractedLink[] {
  const found: ExtractedLink[] = []
  let fence: string | null = null
  text.split(/\r?\n/).forEach((raw, index) => {
    const marker = fenceToggle(raw)
    if (marker !== null) {
      fence = fence === null ? marker : marker === fence ? null : fence
      return
    }
    if (fence !== null) return
    for (const target of linksOnLine(blankInlineCode(raw))) found.push({ line: index + 1, target })
  })
  return found
}

export function markedDirectories(files: readonly string[]): string[] {
  return files
    .filter((path) => path === MARKER || path.endsWith(`/${MARKER}`))
    .map((path) => path.slice(0, Math.max(0, path.length - MARKER.length - 1)))
}

export function exclusionReason(
  path: string,
  excludePaths: readonly string[],
  marked: readonly string[],
): string | null {
  const byEdition = excludePaths.find((prefix) => path === prefix || path.startsWith(`${prefix}/`))
  if (byEdition) return `editions:${byEdition}`
  const byMarker = marked.find((dir) => dir === "" || path === dir || path.startsWith(`${dir}/`))
  return byMarker === undefined ? null : `marker:${byMarker}`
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

function normaliseTarget(raw: string): string {
  const trimmed = raw.trim()
  const unwrapped = trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed
  return unwrapped.replace(/\s+["'(].*$/, "")
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

type Context = {
  community: Set<string>
  communityDirs: Set<string>
  all: Set<string>
  allDirs: Set<string>
  excludePaths: readonly string[]
  marked: readonly string[]
  anchors: (path: string) => Set<string>
  exists: (path: string) => boolean
}

function checkWebdocsRoute(file: string, line: number, target: string, decoded: string, fragment: string | undefined, ctx: Context): LinkIssue[] {
  const route = decoded.replace(/^\/+/, "").replace(/\/+$/, "")
  const base = WEBDOCS_CONTENT + (route ? `/${route}` : "")
  const pages = [`${base}.mdx`, `${base}.md`, `${base}/index.mdx`, `${base}/index.md`]
  const publicAsset = WEBDOCS_PUBLIC + decoded
  const hit = [...pages, publicAsset].find((candidate) => ctx.community.has(candidate))
  if (!hit) return [{ file, line, target, kind: "webdocs-route-missing", detail: pages[0] ?? base }]
  if (fragment && /\.mdx?$/.test(hit) && !ctx.anchors(hit).has(fragment.toLowerCase())) {
    return [{ file, line, target, kind: "missing-anchor", detail: `${hit}#${fragment}` }]
  }
  return []
}

function checkSiteRoute(file: string, line: number, target: string, decoded: string, ctx: Context): LinkIssue[] {
  const site = SITE_ROOTS.find((root) => file.startsWith(root.prefix))
  const detail = posix.normalize(decoded.slice(1))
  if (!site) return [{ file, line, target, kind: "root-absolute", detail }]
  const base = posix.normalize(`${site.base}${decoded}`).replace(/\/+$/, "")
  const hit = site.extensions.some((extension) => ctx.community.has(`${base}${extension}`))
  return hit ? [] : [{ file, line, target, kind: "site-route-missing", detail: base }]
}

function classifyMissing(file: string, line: number, target: string, resolved: string, ctx: Context): LinkIssue {
  const inRepo = ctx.all.has(resolved) || ctx.allDirs.has(resolved)
  const reason = exclusionReason(resolved, ctx.excludePaths, ctx.marked)
  if (inRepo && reason) return { file, line, target, kind: "links-into-excluded", detail: `${resolved} (${reason})` }
  if (inRepo) return { file, line, target, kind: "exists-not-community", detail: resolved }
  if (ctx.exists(resolved)) return { file, line, target, kind: "untracked-or-ignored", detail: resolved }
  return { file, line, target, kind: "missing", detail: resolved }
}

function checkLink(file: string, line: number, raw: string, ctx: Context): LinkIssue[] {
  const target = normaliseTarget(raw)
  if (target.length === 0 || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return []
  const [pathWithQuery, fragment] = target.split("#", 2) as [string, string | undefined]
  const decoded = safeDecode(pathWithQuery.split("?")[0] ?? "")
  if (decoded.startsWith("/") && file.startsWith(WEBDOCS_ROOT)) return checkWebdocsRoute(file, line, target, decoded, fragment, ctx)
  if (decoded.startsWith("/")) return checkSiteRoute(file, line, target, decoded, ctx)
  const resolved = (decoded.length === 0 ? file : posix.normalize(posix.join(posix.dirname(file), decoded))).replace(/\/+$/, "")
  if (resolved.startsWith("..")) return [{ file, line, target, kind: "escapes-repo", detail: resolved }]
  const isFile = ctx.community.has(resolved)
  if (!isFile && !ctx.communityDirs.has(resolved)) return [classifyMissing(file, line, target, resolved, ctx)]
  if (!fragment || !isFile || !/\.mdx?$/.test(resolved)) return []
  const anchor = safeDecode(fragment).toLowerCase()
  if (ctx.anchors(resolved).has(anchor) || /^l\d+(-l\d+)?$/i.test(anchor)) return []
  return [{ file, line, target, kind: "missing-anchor", detail: `${resolved}#${anchor}` }]
}

function countsAsLink(raw: string): boolean {
  const target = normaliseTarget(raw)
  return target.length > 0 && !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith("//")
}

export function findLinkIssues(input: LinkCheckInput): LinkCheckResult {
  const marked = markedDirectories(input.files)
  const community = input.files.filter((path) => exclusionReason(path, input.excludePaths, marked) === null)
  const anchorCache = new Map<string, Set<string>>()
  const ctx: Context = {
    community: new Set(community),
    communityDirs: ancestorDirectories(community),
    all: new Set(input.files),
    allDirs: ancestorDirectories(input.files),
    excludePaths: input.excludePaths,
    marked,
    exists: input.exists,
    anchors: (path) => {
      const cached = anchorCache.get(path)
      if (cached) return cached
      const fresh = collectAnchors(input.read(path))
      anchorCache.set(path, fresh)
      return fresh
    },
  }
  const markdown = community.filter((path) => /\.mdx?$/i.test(path))
  const perFile = markdown.map((file) => extractLinks(input.read(file)).map((link) => ({ file, ...link })))
  const links = perFile.flat()
  const issues = links.flatMap((link) => checkLink(link.file, link.line, link.target, ctx))
  return {
    communityFiles: community.length,
    markdownFiles: markdown.length,
    linksChecked: links.filter((link) => countsAsLink(link.target)).length,
    issues,
  }
}

function gitEnvironment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith("GIT_"),
    ),
  )
}

function gitList(root: string, args: readonly string[]): string[] {
  const result = spawnSync("git", ["ls-files", "-z", ...args], {
    cwd: root,
    env: gitEnvironment(),
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`)
  return result.stdout.split("\0").filter((path) => path.length > 0)
}

export function listRepositoryFiles(root: string, trackedOnly: boolean): string[] {
  const tracked = gitList(root, [])
  const untracked = trackedOnly ? [] : gitList(root, ["--others", "--exclude-standard"])
  return [...new Set([...tracked, ...untracked])].filter((path) => existsSync(join(root, path)))
}

export function readExcludePaths(root: string): string[] {
  const editions: unknown = JSON.parse(readFileSync(join(root, "editions.json"), "utf8"))
  const exportBlock =
    typeof editions === "object" && editions !== null ? Reflect.get(editions, "communityExport") : undefined
  const paths = typeof exportBlock === "object" && exportBlock !== null ? Reflect.get(exportBlock, "excludePaths") : undefined
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) {
    throw new Error("editions.json communityExport.excludePaths must be a list of paths")
  }
  return paths
}

function formatIssue(issue: LinkIssue): string {
  return `  ${issue.file}:${issue.line} [${issue.kind}] ${issue.target} -> ${issue.detail}\n`
}

export function runCli(root: string, args: readonly string[]): number {
  const trackedOnly = args.includes("--tracked-only")
  const files = listRepositoryFiles(root, trackedOnly)
  const result = findLinkIssues({
    files,
    excludePaths: readExcludePaths(root),
    read: (path) => readFileSync(join(root, path), "utf8"),
    exists: (path) => existsSync(join(root, path)),
  })
  const summary = `check-doc-links: ${result.markdownFiles} Markdown files, ${result.linksChecked} links, ${result.issues.length} issues${trackedOnly ? " (tracked files only)" : ""}\n`
  if (result.issues.length === 0) {
    process.stdout.write(summary)
    return 0
  }
  process.stderr.write(summary)
  for (const issue of result.issues) process.stderr.write(formatIssue(issue))
  return 1
}

if (import.meta.main) {
  process.exit(runCli(join(import.meta.dir, ".."), process.argv.slice(2)))
}
