import { describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import { join, relative } from "node:path"
import { SourcesLock } from "../src/build/lock"
import { CATEGORY_IDS } from "../src/categories"
import { domainHash } from "../src/hash"
import { hostSuffixes, normaliseEntryDomain } from "../src/host"
import { loadBundledPack } from "../src/node"

const ROOT = join(import.meta.dir, "..")
const REPO = join(ROOT, "..", "..")
const SCANNED_ROOTS = [ROOT, join(ROOT, "..", "web-category-pack")]
const EXTRA_FILES = [join(REPO, "docs", "architecture", "web-access-governance.md")]
const SKIPPED_DIRECTORIES = new Set(["node_modules", "target", ".cache", ".git"])
const UPSTREAM_DATA_FILES = new Set([join(ROOT, "data", "public_suffix_list.dat")])
const PLAINTEXT_CATEGORIES = new Set(["social-media", "professional-networking"])
const HOSTNAME_TOKEN = /[a-z0-9¡-￿][a-z0-9¡-￿.-]*\.[a-z0-9¡-￿-]{2,63}/g
const SAMPLE_SIZE = 500

async function textFiles(directory: string): Promise<string[]> {
  if (!existsSync(directory)) return []
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : textFiles(path)
      return entry.isFile() ? [path] : []
    }),
  )
  return nested.flat()
}

async function readText(path: string): Promise<string | null> {
  const bytes = await readFile(path)
  return bytes.includes(0) ? null : bytes.toString("utf8")
}

async function scannedTexts(): Promise<{ path: string; text: string }[]> {
  const paths = [...(await Promise.all(SCANNED_ROOTS.map(textFiles))).flat(), ...EXTRA_FILES.filter(existsSync)].filter(
    (path) => !UPSTREAM_DATA_FILES.has(path),
  )
  const texts = await Promise.all(paths.map(async (path) => ({ path, text: await readText(path) })))
  return texts.flatMap(({ path, text }) => (text === null ? [] : [{ path, text: text.toLowerCase() }]))
}

describe("no readable harmful domain names", async () => {
  const { pack } = await loadBundledPack()
  const harmfulMask = CATEGORY_IDS.reduce(
    (mask, id, index) => (PLAINTEXT_CATEGORIES.has(id) ? mask : (mask | (1 << index)) >>> 0),
    0,
  )
  const harmfulHashes = new Set(
    [...pack.entries()].filter((entry) => (entry.categories & harmfulMask) !== 0).map((entry) => entry.hash),
  )
  const texts = await scannedTexts()

  it("scans a meaningful set of files", () => {
    expect(texts.length).toBeGreaterThan(20)
  })

  it("finds no hostname in any text file whose hash is in a hashed category", () => {
    const findings = texts.flatMap(({ path, text }) =>
      [...new Set(text.match(HOSTNAME_TOKEN) ?? [])].flatMap((token) => {
        const domain = normaliseEntryDomain(token)
        if (domain === null) return []
        const hit = hostSuffixes(domain)
          .filter((suffix) => suffix.includes("."))
          .some((suffix) => harmfulHashes.has(domainHash(suffix)))
        return hit ? [`${relative(REPO, path)}: ${domain}`] : []
      }),
    )
    expect(findings).toEqual([])
  })

  it("finds none of a sample of the raw adult list when the build cache holds it", async () => {
    const lock = SourcesLock.parse(JSON.parse(await readFile(join(ROOT, "sources.lock.json"), "utf8")))
    const adult = lock.lists.find((list) => list.id === "shadowwhisperer-adult")
    const cached = adult ? join(ROOT, ".cache", "sources", adult.sha256) : ""
    if (!adult || !existsSync(cached)) return
    const lines = (await readFile(cached, "utf8")).split("\n").filter((line) => line.includes("."))
    const step = Math.max(1, Math.floor(lines.length / SAMPLE_SIZE))
    const sample = lines.filter((_, index) => index % step === 0).map((line) => line.trim().toLowerCase())
    const findings = sample.filter((name) => texts.some(({ text }) => text.includes(name)))
    expect(findings).toEqual([])
  })
})
