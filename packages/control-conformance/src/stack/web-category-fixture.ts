import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  BUNDLED_MANIFEST_PATH,
  BUNDLED_PACK_PATH,
  BUNDLED_SAFETY_NET_PATH,
  decodePack,
  domainHash,
  encodePack,
  normaliseEntryDomain,
  type PackEntry,
  type PackManifest,
  parseManifest,
  sha256Hex,
} from "@ellmgate-ai/web-categories/node"

export const FIXTURE_CATEGORY_HOSTS: Readonly<Record<string, readonly string[]>> = {
  "gambling.fixture.invalid": ["gambling"],
}

export const CONSOLE_CATEGORY_DIR_ENV = "ELLMGATE_TEST_WEB_CATEGORY_DIR"
export const GATEWAY_CATEGORY_PACK_DIR_ENV = "GATEWAY_WEB_CATEGORY_PACK_DIR"

const FIXTURE_BUILD = "0"

export type FixturePack = { readonly bytes: Uint8Array; readonly manifest: PackManifest }

export function webCategoryFixtureDir(stateDir: string): string {
  return join(stateDir, "web-categories")
}

export function webCategoryFixtureEnv(stateDir: string): {
  readonly console: Readonly<Record<string, string>>
  readonly gateway: Readonly<Record<string, string>>
} {
  const directory = webCategoryFixtureDir(stateDir)
  return {
    console: { [CONSOLE_CATEGORY_DIR_ENV]: directory },
    gateway: { [GATEWAY_CATEGORY_PACK_DIR_ENV]: join(directory, "pack") },
  }
}

function fixtureEntry(host: string, mask: number): PackEntry {
  const domain = normaliseEntryDomain(host)
  if (domain === null) throw new Error(`${host} is not a fixture category host`)
  if (mask === 0) throw new Error(`${host} names no category the pack knows`)
  return { hash: domainHash(domain), categories: mask, exact: false }
}

function withEntry(entries: ReadonlyMap<bigint, PackEntry>, added: PackEntry): Map<bigint, PackEntry> {
  const existing = entries.get(added.hash)
  const merged =
    existing === undefined
      ? added
      : { hash: added.hash, categories: (existing.categories | added.categories) >>> 0, exact: false }
  return new Map([...entries, [added.hash, merged]])
}

function fixtureVersion(version: string): string {
  return version.replace(/-\d+$/, `-${FIXTURE_BUILD}`)
}

export function fixturePack(
  bundled: Uint8Array,
  manifest: PackManifest,
  hosts: Readonly<Record<string, readonly string[]>> = FIXTURE_CATEGORY_HOSTS,
): FixturePack {
  const pack = decodePack(bundled)
  const base = new Map([...pack.entries()].map((entry) => [entry.hash, entry] as const))
  const entries = Object.entries(hosts).reduce(
    (current, [host, categories]) => withEntry(current, fixtureEntry(host, pack.maskOf(categories))),
    base,
  )
  const bytes = encodePack(pack.categoryIds, [...entries.values()])
  const added = Object.values(hosts).flat()
  return {
    bytes,
    manifest: {
      ...manifest,
      version: fixtureVersion(manifest.version),
      sha256: sha256Hex(bytes),
      entryCount: entries.size,
      categories: manifest.categories.map((category) => ({
        ...category,
        count: category.count + added.filter((id) => id === category.id).length,
      })),
    },
  }
}

function writeAtomically(path: string, content: Uint8Array | string): void {
  const staged = `${path}.next`
  writeFileSync(staged, content)
  renameSync(staged, path)
}

export function writeWebCategoryFixture(stateDir: string): string {
  const directory = webCategoryFixtureDir(stateDir)
  const packDirectory = join(directory, "pack")
  mkdirSync(packDirectory, { recursive: true })
  const built = fixturePack(
    new Uint8Array(readFileSync(BUNDLED_PACK_PATH)),
    parseManifest(readFileSync(BUNDLED_MANIFEST_PATH, "utf8")),
  )
  writeAtomically(join(packDirectory, "categories.pack"), built.bytes)
  writeAtomically(join(packDirectory, "manifest.json"), `${JSON.stringify(built.manifest, null, 2)}\n`)
  copyFileSync(BUNDLED_SAFETY_NET_PATH, join(directory, "safety-net.txt"))
  return directory
}

export function ensureWebCategoryFixture(stateDir: string): string {
  const directory = webCategoryFixtureDir(stateDir)
  const ready = ["categories.pack", "manifest.json"].every((name) => existsSync(join(directory, "pack", name)))
  return ready && existsSync(join(directory, "safety-net.txt")) ? directory : writeWebCategoryFixture(stateDir)
}
