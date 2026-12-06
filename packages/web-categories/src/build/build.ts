import { CATEGORIES, CATEGORY_IDS, type CategoryId } from "../categories"
import { sha256Hex } from "../hash"
import { PackManifest } from "../manifest"
import { encodePack, packSha256, type PackEntry } from "../pack"
import { parsePublicSuffixList } from "../psl"
import { parseSafetyNet } from "../safety-net"
import {
  hashedFileName,
  parseCuratedDomains,
  parseExclusions,
  parseHashedEntries,
  parseTldRules,
  type HashedEntry,
} from "./curated"
import {
  churnGate,
  churnReports,
  emptyCategoryGate,
  publicSuffixGate,
  safetyNetGate,
  type ChurnReport,
  type GateFailure,
} from "./gates"
import { rawGitHubUrl, repositoryOf, SourcesLock, type ListSource } from "./lock"
import { mergeCategoryData, type Contribution, type MergeStats } from "./merge"
import { parseSourceText, type ParseStats } from "./parse"

export const CURATED_PLAINTEXT: readonly { readonly category: CategoryId; readonly file: string }[] = [
  { category: "social-media", file: "curated/social-media.txt" },
  { category: "professional-networking", file: "curated/professional-networking.txt" },
]

export interface PackageFiles {
  readText(path: string): Promise<string>
  readBytes(path: string): Promise<Uint8Array>
  exists(path: string): Promise<boolean>
}

export type FetchBytes = (url: string, expectedSha256: string) => Promise<Uint8Array>

export interface BuildOptions {
  readonly files: PackageFiles
  readonly fetchBytes: FetchBytes
  readonly allowChurn: boolean
}

export interface SourceReport {
  readonly id: string
  readonly category: CategoryId
  readonly stats: ParseStats
}

export interface BuildResult {
  readonly pack: Uint8Array
  readonly manifest: PackManifest
  readonly manifestText: string
  readonly failures: readonly GateFailure[]
  readonly churn: readonly ChurnReport[]
  readonly sources: readonly SourceReport[]
  readonly merge: MergeStats
}

export class IntegrityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "IntegrityError"
  }
}

async function verifiedLocal(files: PackageFiles, path: string, expected: string): Promise<Uint8Array> {
  const bytes = await files.readBytes(path)
  const actual = sha256Hex(bytes)
  if (actual !== expected) throw new IntegrityError(`${path} sha256 ${actual} does not match the lock (${expected})`)
  return bytes
}

async function readHashed(
  files: PackageFiles,
  kind: "add" | "remove",
): Promise<Map<CategoryId, readonly HashedEntry[]>> {
  const pairs = await Promise.all(
    CATEGORY_IDS.map(async (category): Promise<[CategoryId, readonly HashedEntry[]]> => {
      const path = `curated/hashed/${hashedFileName(category, kind)}`
      if (!(await files.exists(path))) return [category, []]
      return [category, parseHashedEntries(path, await files.readText(path))]
    }),
  )
  return new Map(pairs.filter(([, entries]) => entries.length > 0))
}

async function readPreviousManifest(files: PackageFiles): Promise<PackManifest | null> {
  if (!(await files.exists("pack/manifest.json"))) return null
  return PackManifest.parse(JSON.parse(await files.readText("pack/manifest.json")))
}

function listName(lock: SourcesLock, list: ListSource): string {
  return `${repositoryOf(lock, list).name}: ${list.path}`
}

function countCategories(entries: readonly PackEntry[]): Map<string, number> {
  return new Map(
    CATEGORY_IDS.map((id, index) => [id, entries.filter((entry) => (entry.categories >>> index) & 1).length]),
  )
}

export async function buildCategoryPack(options: BuildOptions): Promise<BuildResult> {
  const { files, fetchBytes } = options
  const lock = SourcesLock.parse(JSON.parse(await files.readText("sources.lock.json")))
  const psl = parsePublicSuffixList(
    new TextDecoder().decode(await verifiedLocal(files, lock.publicSuffixList.file, lock.publicSuffixList.sha256)),
  )
  const seedBytes = await verifiedLocal(files, lock.wikidata.seed, lock.wikidata.sha256)
  for (const repository of lock.repositories) {
    await verifiedLocal(files, repository.licenceFile.copy, repository.licenceFile.sha256)
    await fetchBytes(
      rawGitHubUrl(repository.repo, repository.commit, repository.licenceFile.path),
      repository.licenceFile.sha256,
    )
  }
  const downloaded = await Promise.all(
    lock.lists.map(async (list) => {
      const repository = repositoryOf(lock, list)
      const bytes = await fetchBytes(rawGitHubUrl(repository.repo, repository.commit, list.path), list.sha256)
      return { list, parsed: parseSourceText(new TextDecoder().decode(bytes), list.format, psl) }
    }),
  )
  const curatedPlaintext = await Promise.all(
    CURATED_PLAINTEXT.map(async ({ category, file }) => {
      const text = await files.readText(file)
      return { category, file, sha256: sha256Hex(text), domains: parseCuratedDomains(file, text, psl) }
    }),
  )
  const tldText = await files.readText("curated/tld-rules.json")
  const tldRules = parseTldRules(tldText, psl)
  const exclusionsText = await files.readText("curated/exclusions.txt")
  const exclusions = parseExclusions("curated/exclusions.txt", exclusionsText)
  const safetyNetText = await files.readText("safety-net.txt")
  const safetyNet = parseSafetyNet(safetyNetText)
  const hashedAdds = await readHashed(files, "add")
  const hashedRemoves = await readHashed(files, "remove")
  const contributions: Contribution[] = [
    ...downloaded.map(({ list, parsed }) => ({ sourceId: list.id, category: list.category, domains: parsed.domains })),
    ...curatedPlaintext.map(({ category, file, domains }) => ({ sourceId: file, category, domains })),
  ]
  const merged = mergeCategoryData({
    categoryIds: CATEGORY_IDS,
    contributions,
    tldRules,
    hashedAdds,
    hashedRemoves,
    exclusions,
    safetyNet,
  })
  const pack = encodePack(CATEGORY_IDS, merged.entries)
  const counts = countCategories(merged.entries)
  const previous = await readPreviousManifest(files)
  const churn = churnReports(previous, counts, merged.entries.length)
  const failures = [
    ...safetyNetGate(merged.entries, merged.plaintextDomains, safetyNet),
    ...publicSuffixGate(merged.entries, psl, new Set(tldRules.map((rule) => rule.tld))),
    ...emptyCategoryGate(counts),
    ...churnGate(previous, churn, options.allowChurn),
  ]
  const hashedCount = [...hashedAdds.values()].reduce((total, entries) => total + entries.length, 0)
  const hashedText = (
    await Promise.all(
      CATEGORY_IDS.flatMap((category) =>
        (["add", "remove"] as const).map(async (kind) => {
          const path = `curated/hashed/${hashedFileName(category, kind)}`
          return (await files.exists(path)) ? await files.readText(path) : ""
        }),
      ),
    )
  ).join("\n")
  const manifest = PackManifest.parse({
    format: 1,
    version: `${lock.snapshot.date.replaceAll("-", ".")}-${lock.snapshot.revision}`,
    createdAt: `${lock.snapshot.date}T00:00:00.000Z`,
    sha256: packSha256(pack),
    entryCount: merged.entries.length,
    categories: CATEGORIES.map((category) => ({
      id: category.id,
      label: category.label,
      count: counts.get(category.id) ?? 0,
      limited: category.limited,
    })),
    sources: [
      ...downloaded.map(({ list, parsed }) => {
        const repository = repositoryOf(lock, list)
        return {
          name: listName(lock, list),
          licence: repository.licence,
          url: rawGitHubUrl(repository.repo, repository.commit, list.path),
          commit: repository.commit,
          sha256: list.sha256,
          entries: parsed.stats.accepted,
        }
      }),
      {
        name: "Wikidata social networking services (curation seed)",
        licence: "CC0-1.0",
        url: lock.wikidata.endpoint,
        commit: null,
        sha256: sha256Hex(seedBytes),
        entries: new TextDecoder()
          .decode(seedBytes)
          .split("\n")
          .filter((line) => line.startsWith("Q")).length,
      },
      ...curatedPlaintext.map(({ file, sha256, domains }) => ({
        name: `Ellmgate curation: ${file}`,
        licence: "Ellmgate",
        url: `packages/web-categories/${file}`,
        commit: null,
        sha256,
        entries: domains.length,
      })),
      {
        name: "Ellmgate TLD rules",
        licence: "Ellmgate",
        url: "packages/web-categories/curated/tld-rules.json",
        commit: null,
        sha256: sha256Hex(tldText),
        entries: tldRules.length,
      },
      {
        name: "Ellmgate curation: hashed entries",
        licence: "Ellmgate",
        url: "packages/web-categories/curated/hashed",
        commit: null,
        sha256: sha256Hex(hashedText),
        entries: hashedCount,
      },
    ],
  })
  return {
    pack,
    manifest,
    manifestText: `${JSON.stringify(manifest, null, 2)}\n`,
    failures,
    churn,
    sources: downloaded.map(({ list, parsed }) => ({ id: list.id, category: list.category, stats: parsed.stats })),
    merge: merged.stats,
  }
}
