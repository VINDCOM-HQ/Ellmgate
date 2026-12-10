import { existsSync, readFileSync, statSync } from "node:fs"
import { basename, extname, join } from "node:path"
import { enterpriseCrateNames, enterpriseNpmNames, type Editions } from "./editions"
import { COMMUNITY_SCAN_ALLOWLIST } from "./scan-allowlist"
import type { AllowEntry } from "./scan-allowlist-types"
import { enterpriseCopyLines, isDockerfile } from "./tree"

export { COMMUNITY_SCAN_ALLOWLIST, type AllowEntry }

export type ScanFinding = {
  readonly file: string
  readonly line: number
  readonly kind: "npm" | "path" | "crate" | "private" | "nul"
  readonly match: string
  readonly text: string
}

const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
  ".tif",
  ".tiff",
  ".ico",
  ".icns",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".xz",
  ".7z",
  ".wasm",
  ".bin",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".node",
  ".mp3",
  ".mp4",
  ".wav",
  ".ogg",
  ".webm",
  ".mov",
  ".db",
  ".sqlite",
  ".lockb",
])

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".svelte",
  ".astro",
  ".vue",
  ".rs",
  ".toml",
  ".json",
  ".jsonc",
  ".json5",
  ".yml",
  ".yaml",
  ".sh",
  ".bash",
  ".ps1",
  ".psm1",
  ".bat",
  ".cmd",
  ".lock",
  ".md",
  ".mdx",
  ".mdc",
  ".txt",
  ".sql",
  ".css",
  ".scss",
  ".html",
  ".htm",
  ".svg",
  ".xml",
  ".plist",
  ".nix",
  ".py",
  ".go",
  ".kdl",
  ".conf",
  ".ini",
  ".env",
  ".example",
  ".tmpl",
  ".template",
  ".dockerfile",
])

const SKIPPED_FILES: ReadonlySet<string> = new Set(["bun.lock"])
const MAX_SCAN_BYTES = 4 * 1024 * 1024

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

type Pattern = { readonly kind: ScanFinding["kind"]; readonly regex: RegExp }

const IMAGE_NAME = "(?:[\\w.*-]|<\\w+>|\\$\\{\\w+\\})"

export const PRIVATE_REPOSITORY_PATTERNS: readonly Pattern[] = [
  {
    kind: "private",
    regex: new RegExp(`vindcomofficial/(?!${IMAGE_NAME}*-community(?!${IMAGE_NAME}))${IMAGE_NAME}+`, "i"),
  },
  { kind: "private", regex: /(?<![@\w-])VINDCOM-HQ\/(?!ellmgate(?:\.git)?(?![\w-]|\.\w))[\w.-]+/i },
]

function isFilePath(path: string): boolean {
  return /[^.]\.[A-Za-z0-9]+$/.test(path.split("/").pop() ?? "")
}

export function buildPatterns(editions: Editions): Pattern[] {
  const npm = enterpriseNpmNames(editions).map((name) => ({
    kind: "npm" as const,
    regex: new RegExp(`["'\`]${escapeRegex(name)}(?:/[^"'\`\\s]*)?["'\`]`),
  }))
  const unscanned = new Set(editions.unscannedPaths)
  const scannedPaths = editions.excludePaths.filter((path) => !unscanned.has(path))
  const paths = scannedPaths.map((path) => ({
    kind: "path" as const,
    regex: isFilePath(path)
      ? new RegExp(`(?<![\\w.\\\\-])${escapeRegex(path)}(?![\\w.-])`)
      : new RegExp(`(?<![\\w.\\\\-])(?:\\.{1,2}/)*${escapeRegex(path)}/`),
  }))
  const crates = enterpriseCrateNames(editions).flatMap((crate) => [
    { kind: "crate" as const, regex: new RegExp(`(?<![\\w-])${escapeRegex(crate)}(?![\\w-])`) },
    { kind: "crate" as const, regex: new RegExp(`(?<!\\w)${escapeRegex(crate.replaceAll("-", "_"))}(?!\\w)`) },
  ])
  return [...npm, ...paths, ...crates, ...PRIVATE_REPOSITORY_PATTERNS]
}

function extensionOf(file: string): string {
  return extname(file).toLowerCase()
}

export function isTextExtension(file: string): boolean {
  return isDockerfile(file) || TEXT_EXTENSIONS.has(extensionOf(file))
}

export function isScannable(file: string): boolean {
  if (SKIPPED_FILES.has(basename(file))) return false
  return !BINARY_EXTENSIONS.has(extensionOf(file))
}

const EMBEDDED_DATA_URI = /data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g

export function withoutEmbeddedData(text: string): string {
  return text.replace(EMBEDDED_DATA_URI, "data:")
}

function fileMatches(entry: AllowEntry, file: string): boolean {
  return entry.file.endsWith("/") ? file.startsWith(entry.file) : entry.file === file
}

export function isAllowlisted(file: string, text: string, allowlist: readonly AllowEntry[]): boolean {
  return allowlist.some(
    (entry) => fileMatches(entry, file) && (entry.contains === undefined || text.includes(entry.contains)),
  )
}

export function scanText(
  file: string,
  content: string,
  patterns: readonly Pattern[],
  allowlist: readonly AllowEntry[],
): ScanFinding[] {
  return content.split("\n").flatMap((text, index) => {
    if (isAllowlisted(file, text, allowlist)) return []
    const searchable = withoutEmbeddedData(text)
    return patterns.flatMap((pattern) => {
      const match = pattern.regex.exec(searchable)
      return match
        ? [{ file, line: index + 1, kind: pattern.kind, match: match[0], text: text.trim().slice(0, 200) }]
        : []
    })
  })
}

export function dockerfileFindings(
  file: string,
  content: string,
  editions: Editions,
  allowlist: readonly AllowEntry[],
): ScanFinding[] {
  if (!isDockerfile(file)) return []
  const removable = new Set(enterpriseCopyLines(content, editions.excludePaths))
  return content
    .split("\n")
    .flatMap((text, index) =>
      removable.has(text) && !isAllowlisted(file, text, allowlist)
        ? [{ file, line: index + 1, kind: "path" as const, match: "COPY", text: text.trim().slice(0, 200) }]
        : [],
    )
}

export function nulFinding(file: string, content: Buffer): ScanFinding | null {
  const offset = content.indexOf(0)
  if (offset === -1) return null
  const line = content.subarray(0, offset).toString("utf8").split("\n").length
  return { file, line, kind: "nul", match: "NUL", text: "NUL byte in a text file" }
}

export function scanContent(
  file: string,
  content: Buffer,
  editions: Editions,
  patterns: readonly Pattern[],
  allowlist: readonly AllowEntry[],
): ScanFinding[] {
  const nul = nulFinding(file, content)
  if (nul) return isTextExtension(file) ? [nul] : []
  const text = content.toString("utf8")
  return [...scanText(file, text, patterns, allowlist), ...dockerfileFindings(file, text, editions, allowlist)]
}

export function scanTree(
  root: string,
  files: readonly string[],
  editions: Editions,
  allowlist: readonly AllowEntry[] = COMMUNITY_SCAN_ALLOWLIST,
): ScanFinding[] {
  const patterns = buildPatterns(editions)
  return files.filter(isScannable).flatMap((file) => {
    const path = join(root, file)
    if (!existsSync(path) || statSync(path).size > MAX_SCAN_BYTES) return []
    return scanContent(file, readFileSync(path), editions, patterns, allowlist)
  })
}
