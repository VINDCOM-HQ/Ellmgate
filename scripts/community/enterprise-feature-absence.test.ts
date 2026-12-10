import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import {
  ELLMGATE_COMMUNITY_BASELINE,
  ELLMGATE_PRICING_EDITIONS,
} from "../../packages/platform-core/src/pricing/ellmgate-pricing"
import { communityFeatures, enterpriseFeatures } from "../../packages/website/src/data/features"
import { enterpriseNpmNames, loadEditions } from "./editions"
import { EDITIONS_FILE, EXPORT_REGENERATED_FILES, exportedEditionsText } from "./editions-export"
import { EXCEPTIONS } from "./enterprise-feature-absence-exceptions"
import { communityFiles, listTrackedFiles, listUntrackedFiles, stripManifest, untrackedCommunityFiles } from "./tree"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const GUARD_FILE = "scripts/community/enterprise-feature-absence.test.ts"
const MAX_SCANNED_BYTES = 4 * 1024 * 1024
const ENTERPRISE_ONLY_PATTERN = /hive-mind|hivemind|hive_mind|hiveMind|collective-intelligence/i

const OVERSIZED_ALLOWED: ReadonlyMap<string, string> = new Map<string, string>([])

const editions = loadEditions(REPO_ROOT)
const tracked = listTrackedFiles(REPO_ROOT)
const communityTree: readonly string[] = [
  ...communityFiles(tracked, editions),
  ...untrackedCommunityFiles(tracked, listUntrackedFiles(REPO_ROOT), editions),
].filter((path) => existsSync(join(REPO_ROOT, path)))

const scannedFiles: readonly string[] = communityTree.filter(
  (path) => path !== GUARD_FILE && !EXPORT_REGENERATED_FILES.has(path),
)

function isOversized(path: string): boolean {
  return statSync(join(REPO_ROOT, path)).size > MAX_SCANNED_BYTES
}

function exportedManifestText(path: string, content: string): string {
  if (basename(path) !== "package.json") return content
  const manifest: unknown = JSON.parse(content)
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return content
  const stripped = stripManifest({ ...manifest }, new Set(enterpriseNpmNames(editions)), editions.excludePaths)
  return JSON.stringify(stripped)
}

function exportedText(path: string, content: string): string {
  if (path === EDITIONS_FILE) {
    return exportedEditionsText(REPO_ROOT, communityTree, editions, content, exportedManifestText)
  }
  return exportedManifestText(path, content)
}

function namesEnterpriseOnlyFeature(path: string): boolean {
  const content = readFileSync(join(REPO_ROOT, path))
  if (content.includes(0)) return false
  return ENTERPRISE_ONLY_PATTERN.test(exportedText(path, content.toString("utf8")))
}

const oversizedFiles: readonly string[] = scannedFiles.filter((path) => isOversized(path))
const filesWithHits: ReadonlySet<string> = new Set(
  scannedFiles.filter((path) => !isOversized(path)).filter((path) => namesEnterpriseOnlyFeature(path)),
)
const exceptedFiles: ReadonlySet<string> = new Set(EXCEPTIONS.map(([file]) => file))

describe("Enterprise-only features are absent from the Community tree", () => {
  it("lists each excepted file once", () => {
    expect(exceptedFiles.size).toBe(EXCEPTIONS.length)
  })

  it("finds no mention outside the exception list", () => {
    expect([...filesWithHits].filter((file) => !exceptedFiles.has(file)).sort()).toEqual([])
  })

  it("keeps the public wiki comparison specific to Enterprise", () => {
    const mentionsFeature = (value: unknown) => ENTERPRISE_ONLY_PATTERN.test(JSON.stringify(value))
    expect(communityFeatures.some(mentionsFeature)).toBe(false)
    expect(ELLMGATE_COMMUNITY_BASELINE.some(mentionsFeature)).toBe(false)
    expect(ELLMGATE_PRICING_EDITIONS.filter((edition) => edition.id === "community").some(mentionsFeature)).toBe(false)
    expect(enterpriseFeatures.filter(mentionsFeature).every((feature) => feature.edition === "enterprise")).toBe(true)
  })

  it("keeps the list tight: every excepted file still mentions the feature", () => {
    expect(EXCEPTIONS.map(([file]) => file).filter((file) => !filesWithHits.has(file))).toEqual([])
  })

  it("justifies every excepted file", () => {
    expect(EXCEPTIONS.filter(([, , reason]) => reason.trim().length === 0)).toEqual([])
  })

  it("scans the whole Community tree, including the root files, scripts, workflows and docker/", () => {
    for (const file of ["docker-compose.yml", ".env.example", "README.md", EDITIONS_FILE, "package.json"]) {
      expect(scannedFiles).toContain(file)
    }
    for (const prefix of ["docker/", "scripts/", ".github/workflows/", "packages/", "sdks/"]) {
      expect(scannedFiles.some((path) => path.startsWith(prefix))).toBe(true)
    }
    expect(scannedFiles.some((path) => path.startsWith(`${editions.enterpriseRoot}/`))).toBe(false)
  })

  it("scans the editions registry and manifests as the Community export writes them", () => {
    expect(
      exportedText("package.json", JSON.stringify({ dependencies: { [enterpriseNpmNames(editions)[0] ?? ""]: "1" } })),
    ).toBe(JSON.stringify({ dependencies: {} }))
    const exported: unknown = JSON.parse(
      exportedText(EDITIONS_FILE, readFileSync(join(REPO_ROOT, EDITIONS_FILE), "utf8")),
    )
    expect(typeof exported === "object" && exported !== null && "enterprise" in exported).toBe(true)
  })

  it("skips no file for size unless it is listed with a reason", () => {
    expect(oversizedFiles.filter((path) => !OVERSIZED_ALLOWED.has(path))).toEqual([])
    expect([...OVERSIZED_ALLOWED.keys()].filter((path) => !oversizedFiles.includes(path))).toEqual([])
    expect([...OVERSIZED_ALLOWED.values()].filter((reason) => reason.trim().length === 0)).toEqual([])
  })
})
