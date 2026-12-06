import { describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  ELLMGATE_COMMUNITY_BASELINE,
  ELLMGATE_PRICING_EDITIONS,
} from "../../packages/platform-core/src/pricing/ellmgate-pricing"
import { communityFeatures, enterpriseFeatures } from "../../packages/website/src/data/features"
import { KEEP } from "./hivemind-absence-keep"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const SCANNED_ROOTS = ["packages", "sdks", "docker"] as const
const SCANNED_FILES = ["docker-compose.yml", ".env.example"] as const
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "build",
  "dist",
  ".svelte-kit",
  "target",
  "playwright-report",
  "test-results",
  "coverage",
  "logs",
])
const TRACKED_DOT_DIRECTORIES: ReadonlySet<string> = new Set([".well-known", ".cargo"])
const MAX_SCANNED_BYTES = 4 * 1024 * 1024
const HIVEMIND_PATTERN = /hive-mind|hivemind|hive_mind|hiveMind|collective-intelligence/i

const OVERSIZED_ALLOWED: ReadonlyMap<string, string> = new Map<string, string>([])

function isSkippedDirectory(name: string): boolean {
  return SKIPPED_DIRECTORIES.has(name) || (name.startsWith(".") && !TRACKED_DOT_DIRECTORIES.has(name))
}

function isLocalEnvFile(name: string): boolean {
  return name === ".env" || (name.startsWith(".env.") && name !== ".env.example")
}

function walk(relative: string): string[] {
  return readdirSync(join(REPO_ROOT, relative), { withFileTypes: true }).flatMap((entry) => {
    const path = `${relative}/${entry.name}`
    if (entry.isDirectory()) return isSkippedDirectory(entry.name) ? [] : walk(path)
    return entry.isFile() && !isLocalEnvFile(entry.name) ? [path] : []
  })
}

function isOversized(path: string): boolean {
  return statSync(join(REPO_ROOT, path)).size > MAX_SCANNED_BYTES
}

function mentionsHiveMind(path: string): boolean {
  const content = readFileSync(join(REPO_ROOT, path))
  if (content.includes(0)) return false
  return HIVEMIND_PATTERN.test(content.toString("utf8"))
}

function ignoredPaths(): readonly string[] {
  const listed = spawnSync("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
  })
  if (listed.status !== 0) throw new Error("git could not list the ignored files")
  return listed.stdout.split("\n").filter((line) => line.length > 0)
}

const IGNORED: readonly string[] = ignoredPaths()

function isIgnored(path: string): boolean {
  return IGNORED.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry))
}

const scannedFiles: readonly string[] = [...SCANNED_ROOTS.flatMap((root) => walk(root)), ...SCANNED_FILES].filter(
  (path) => !isIgnored(path),
)
const oversizedFiles: readonly string[] = scannedFiles.filter((path) => isOversized(path))
const filesWithHits: ReadonlySet<string> = new Set(
  scannedFiles.filter((path) => !isOversized(path)).filter((path) => mentionsHiveMind(path)),
)
const keptFiles: ReadonlySet<string> = new Set(KEEP.map(([file]) => file))

describe("HiveMind is absent from Community packages", () => {
  it("lists each kept file once", () => {
    expect(keptFiles.size).toBe(KEEP.length)
  })

  it("finds no HiveMind mention outside the KEEP list", () => {
    expect([...filesWithHits].filter((file) => !keptFiles.has(file)).sort()).toEqual([])
  })

  it("keeps the public wiki comparison specific to Enterprise", () => {
    const mentionsWiki = (value: unknown) => HIVEMIND_PATTERN.test(JSON.stringify(value))
    expect(communityFeatures.some(mentionsWiki)).toBe(false)
    expect(ELLMGATE_COMMUNITY_BASELINE.some(mentionsWiki)).toBe(false)
    expect(ELLMGATE_PRICING_EDITIONS.filter((edition) => edition.id === "community").some(mentionsWiki)).toBe(false)
    expect(enterpriseFeatures.filter(mentionsWiki).every((feature) => feature.edition === "enterprise")).toBe(true)
  })

  it("keeps the list tight: every kept file still mentions HiveMind", () => {
    expect(KEEP.map(([file]) => file).filter((file) => !filesWithHits.has(file))).toEqual([])
  })

  it("justifies every kept file", () => {
    expect(KEEP.filter(([, , reason]) => reason.trim().length === 0)).toEqual([])
  })

  it("scans the root Compose file, .env.example and docker/", () => {
    expect(scannedFiles).toContain("docker-compose.yml")
    expect(scannedFiles).toContain(".env.example")
    expect(scannedFiles.some((path) => path.startsWith("docker/"))).toBe(true)
  })

  it("skips no file for size unless it is listed with a reason", () => {
    expect(oversizedFiles.filter((path) => !OVERSIZED_ALLOWED.has(path))).toEqual([])
    expect([...OVERSIZED_ALLOWED.keys()].filter((path) => !oversizedFiles.includes(path))).toEqual([])
    expect([...OVERSIZED_ALLOWED.values()].filter((reason) => reason.trim().length === 0)).toEqual([])
  })
})
