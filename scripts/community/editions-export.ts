import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isExcluded, type Editions, type EnterpriseEntry } from "./editions"

export const EDITIONS_FILE = "editions.json"

export const EXPORT_REGENERATED_FILES: ReadonlySet<string> = new Set(["bun.lock"])

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function entryNeedles(entry: EnterpriseEntry): string[] {
  const crate = entry.crate === null ? [] : [entry.crate, entry.crate.replaceAll("-", "_")]
  return [entry.npm, ...crate, entry.path].filter((needle): needle is string => needle !== null && needle.length > 0)
}

export function isReferenceSource(path: string): boolean {
  return path !== EDITIONS_FILE && !EXPORT_REGENERATED_FILES.has(path)
}

export function referencedEntryIndexes(editions: Editions, texts: Iterable<string>): Set<number> {
  const needles = editions.enterprise.map(entryNeedles)
  const found = new Set<number>()
  for (const text of texts) {
    needles.forEach((list, index) => {
      if (!found.has(index) && list.some((needle) => text.includes(needle))) found.add(index)
    })
    if (found.size === needles.length) break
  }
  return found
}

function keptPaths(value: unknown, keep: (path: string) => boolean): unknown {
  return Array.isArray(value) ? value.filter((path) => typeof path === "string" && keep(path)) : value
}

export function communityEditionsManifest(
  raw: JsonRecord,
  editions: Editions,
  referenced: ReadonlySet<number>,
  existsInTree: (path: string) => boolean,
): JsonRecord {
  const keepPath = (path: string) => path === editions.enterpriseRoot || existsInTree(path)
  const exportSection = isRecord(raw.communityExport) ? raw.communityExport : {}
  const excludePaths = keptPaths(exportSection.excludePaths, keepPath)
  const remaining = Array.isArray(excludePaths) ? new Set(excludePaths) : new Set<unknown>()
  const unscanned =
    "unscannedPaths" in exportSection
      ? { unscannedPaths: keptPaths(exportSection.unscannedPaths, (path) => remaining.has(path)) }
      : {}
  const enterprise = Array.isArray(raw.enterprise)
    ? raw.enterprise.filter((_, index) => referenced.has(index))
    : raw.enterprise
  return {
    ...raw,
    communityExport: { ...exportSection, excludePaths, ...unscanned },
    enterprise,
  }
}

function readText(path: string): string | null {
  const content = readFileSync(path)
  return content.includes(0) ? null : content.toString("utf8")
}

export type TextView = (file: string, text: string) => string

const AS_WRITTEN: TextView = (_file, text) => text

function* treeTexts(dest: string, files: readonly string[], view: TextView): Generator<string> {
  for (const file of files) {
    if (!isReferenceSource(file)) continue
    const path = join(dest, file)
    if (!existsSync(path)) continue
    const text = readText(path)
    if (text !== null) yield view(file, text)
  }
}

export function exportedEditionsText(
  dest: string,
  files: readonly string[],
  editions: Editions,
  original: string,
  view: TextView = AS_WRITTEN,
): string {
  const raw: unknown = JSON.parse(original)
  if (!isRecord(raw)) throw new Error("editions.json: root must be an object")
  const referenced = referencedEntryIndexes(editions, treeTexts(dest, files, view))
  const manifest = communityEditionsManifest(raw, editions, referenced, (path) =>
    files.some((file) => isExcluded(file, [path])),
  )
  return `${JSON.stringify(manifest, null, 2)}${original.endsWith("\n") ? "\n" : ""}`
}

export function rewriteEditionsForExport(dest: string, files: readonly string[], editions: Editions): boolean {
  const path = join(dest, EDITIONS_FILE)
  if (!files.includes(EDITIONS_FILE) || !existsSync(path)) return false
  const original = readFileSync(path, "utf8")
  const next = exportedEditionsText(dest, files, editions, original)
  if (JSON.stringify(JSON.parse(original)) === JSON.stringify(JSON.parse(next))) return false
  writeFileSync(path, next)
  return true
}
