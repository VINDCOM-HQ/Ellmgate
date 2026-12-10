import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../packages/platform-core/src/testing/scratch-dir"
import { isUnderMarkedDirectory, markedDirectories } from "./exclude-marker"
import { enterpriseNpmNames, isExcluded, type Editions } from "./editions"
import { rewriteEditionsForExport } from "./editions-export"

const GIT_ENV_KEYS: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_WORK_TREE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_COMMON_DIR",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
])

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const

export type TransformReport = {
  readonly manifests: readonly string[]
  readonly editions: boolean
}

export function gitSafeEnv(extra: Record<string, string> = {}): Record<string, string> {
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !GIT_ENV_KEYS.has(entry[0]),
  )
  return { ...Object.fromEntries(inherited), ...extra }
}

function git(args: readonly string[], cwd: string): string {
  const result = spawnSync("git", args, { cwd, env: gitSafeEnv(), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${(result.stderr ?? "").trim()}`)
  }
  return result.stdout
}

export function listTrackedFiles(repoRoot: string): string[] {
  return git(["ls-files", "-z"], repoRoot)
    .split("\0")
    .filter((path) => path.length > 0)
}

export function listUntrackedFiles(repoRoot: string): string[] {
  return git(["ls-files", "-z", "--others", "--exclude-standard"], repoRoot)
    .split("\0")
    .filter((path) => path.length > 0)
}

export function untrackedCommunityFiles(
  tracked: readonly string[],
  untracked: readonly string[],
  editions: Editions,
): string[] {
  const marked = markedDirectories([...tracked, ...untracked])
  return untracked.filter((path) => !isExcluded(path, editions.excludePaths) && !isUnderMarkedDirectory(path, marked))
}

export type ExportProblems = {
  readonly missing: readonly string[]
  readonly untracked: readonly string[]
}

export function describeExportProblems(problems: ExportProblems): string[] {
  return [
    ...problems.missing.map((path) => `tracked but missing from the working tree: ${path}`),
    ...problems.untracked.map((path) => `untracked and not ignored under an exported path: ${path}`),
  ]
}

export function trackedChanges(repoRoot: string): string[] {
  return git(["status", "--porcelain", "--untracked-files=no"], repoRoot)
    .split("\n")
    .filter((line) => line.trim().length > 0)
}

export function communityFiles(tracked: readonly string[], editions: Editions): string[] {
  const marked = markedDirectories(tracked)
  return tracked.filter((path) => !isExcluded(path, editions.excludePaths) && !isUnderMarkedDirectory(path, marked))
}

export function trustedTempRoot(platform: NodeJS.Platform, home: string): string | null {
  return platform === "win32" ? null : join(home, ".cache", "ellmgate-community-check")
}

export type WorkDir = ScratchDir

export function makeWorkDir(prefix: string): WorkDir {
  return createScratchDirSync(prefix)
}

export function removeWorkDir(dir: WorkDir): void {
  removeScratchDirSync(dir)
}

export function copyTree(
  repoRoot: string,
  dest: string,
  files: readonly string[],
): { copied: number; missing: string[] } {
  const missing: string[] = []
  let copied = 0
  for (const file of files) {
    const source = join(repoRoot, file)
    if (!existsSync(source)) {
      missing.push(file)
      continue
    }
    const target = join(dest, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(source, target)
    copied += 1
  }
  return { copied, missing }
}

function pathSegments(path: string): string[] {
  return path.split("/").filter((segment) => segment.length > 0 && segment !== ".")
}

function containsSegments(token: string, excluded: string): boolean {
  const haystack = pathSegments(token.replaceAll("\\", "/"))
  const needle = pathSegments(excluded)
  if (needle.length === 0 || needle.length > haystack.length) return false
  return haystack.some((_, start) => needle.every((segment, offset) => haystack[start + offset] === segment))
}

function copySources(line: string): string[] | null {
  const match = /^\s*(?:COPY|ADD)\s+(.*)$/i.exec(line)
  if (!match || line.trimEnd().endsWith("\\")) return null
  const tokens = (match[1] ?? "")
    .trim()
    .split(/\s+/)
    .filter((token) => !token.startsWith("--"))
  return tokens.length >= 2 ? tokens.slice(0, -1) : null
}

export function isDockerfile(path: string): boolean {
  const name = basename(path)
  return name === "Dockerfile" || name.startsWith("Dockerfile.") || name.endsWith(".Dockerfile")
}

export function enterpriseCopyLines(text: string, excludePaths: readonly string[]): string[] {
  return text.split("\n").filter((line) => {
    const sources = copySources(line)
    return (
      sources !== null && sources.some((source) => excludePaths.some((excluded) => containsSegments(source, excluded)))
    )
  })
}

export type Manifest = Record<string, unknown>

function withoutNames(section: unknown, names: ReadonlySet<string>): unknown {
  if (typeof section !== "object" || section === null || Array.isArray(section)) return section
  return Object.fromEntries(Object.entries(section).filter(([name]) => !names.has(name)))
}

function workspaceEntryExcluded(entry: unknown, excludePaths: readonly string[]): boolean {
  if (typeof entry !== "string") return false
  const literalPrefix = entry.split(/[*{[]/)[0] ?? ""
  return isExcluded(literalPrefix.replace(/\/+$/, ""), excludePaths) || isExcluded(entry, excludePaths)
}

function withoutWorkspaces(workspaces: unknown, excludePaths: readonly string[]): unknown {
  if (Array.isArray(workspaces)) return workspaces.filter((entry) => !workspaceEntryExcluded(entry, excludePaths))
  if (typeof workspaces === "object" && workspaces !== null) {
    const packages = (workspaces as Manifest).packages
    if (!Array.isArray(packages)) return workspaces
    return { ...workspaces, packages: packages.filter((entry) => !workspaceEntryExcluded(entry, excludePaths)) }
  }
  return workspaces
}

export function stripManifest(
  manifest: Manifest,
  names: ReadonlySet<string>,
  excludePaths: readonly string[],
): Manifest {
  const sections = Object.fromEntries(
    DEPENDENCY_FIELDS.filter((field) => field in manifest).map((field) => [
      field,
      withoutNames(manifest[field], names),
    ]),
  )
  const workspaces =
    "workspaces" in manifest ? { workspaces: withoutWorkspaces(manifest.workspaces, excludePaths) } : {}
  return { ...manifest, ...sections, ...workspaces }
}

export function manifestRewrittenByExport(manifest: Manifest, editions: Editions): boolean {
  const stripped = stripManifest(manifest, new Set(enterpriseNpmNames(editions)), editions.excludePaths)
  return JSON.stringify(stripped) !== JSON.stringify(manifest)
}

function rewriteManifest(file: string, names: ReadonlySet<string>, excludePaths: readonly string[]): boolean {
  const original = readFileSync(file, "utf8")
  const parsed = JSON.parse(original) as Manifest
  const next = `${JSON.stringify(stripManifest(parsed, names, excludePaths), null, 2)}${original.endsWith("\n") ? "\n" : ""}`
  if (JSON.stringify(parsed) === JSON.stringify(JSON.parse(next))) return false
  writeFileSync(file, next)
  return true
}

export function applyCommunityTransforms(dest: string, files: readonly string[], editions: Editions): TransformReport {
  const names = new Set(enterpriseNpmNames(editions))
  const manifests = files
    .filter((file) => basename(file) === "package.json" && existsSync(join(dest, file)))
    .filter((file) => rewriteManifest(join(dest, file), names, editions.excludePaths))
  return { manifests, editions: rewriteEditionsForExport(dest, files, editions) }
}

export function initGitRepo(dest: string): void {
  git(["init", "--quiet", "--initial-branch=main"], dest)
}

export function trackCopiedFiles(dest: string): void {
  git(["add", "--all", "--", "."], dest)
}
