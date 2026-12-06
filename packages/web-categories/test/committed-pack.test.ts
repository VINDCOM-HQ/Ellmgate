import { describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { SourcesLock } from "../src/build/lock"
import { CATEGORIES, CATEGORY_IDS } from "../src/categories"
import { sha256Hex } from "../src/hash"
import { categoriseHost, loadBundledPack, loadBundledSafetyNet } from "../src/node"

const ROOT = join(import.meta.dir, "..")
const ALLOWED_LICENCES = new Set(["Unlicense", "MIT", "CC0-1.0", "Ellmgate"])

const FULL_PACK_SCAN_TIMEOUT_MS = 30_000

describe("committed category pack", async () => {
  const { pack, bytes, manifest } = await loadBundledPack()
  const safetyNet = await loadBundledSafetyNet()

  it(
    "matches its manifest",
    () => {
      expect(manifest.sha256).toBe(sha256Hex(bytes))
      expect(manifest.entryCount).toBe(pack.entryCount)
      expect(pack.categoryIds).toEqual([...CATEGORY_IDS])
      const counts = CATEGORY_IDS.map(
        (_, index) => [...pack.entries()].filter((entry) => (entry.categories >>> index) & 1).length,
      )
      expect(manifest.categories.map((category) => category.count)).toEqual(counts)
      expect(manifest.categories.map(({ id, label, limited }) => ({ id, label, limited }))).toEqual(
        CATEGORIES.map(({ id, label, limited }) => ({ id, label, limited })),
      )
    },
    FULL_PACK_SCAN_TIMEOUT_MS,
  )

  it("only credits sources under allowed licences", () => {
    expect(manifest.sources.every((source) => ALLOWED_LICENCES.has(source.licence))).toBe(true)
  })

  it("never categorises a safety net domain", () => {
    for (const domain of safetyNet.domains) {
      expect({ domain, categories: pack.lookup(domain) }).toEqual({ domain, categories: [] })
      expect(categoriseHost(pack, `sub.${domain}`, safetyNet).safetyNet).toBe(true)
    }
  })

  it("categorises the curated plaintext categories", () => {
    expect(pack.lookup("facebook.com")).toEqual(["social-media"])
    expect(pack.lookup("m.facebook.com")).toEqual(["social-media"])
    expect(pack.lookup("www.linkedin.com")).toEqual(["professional-networking"])
    expect(pack.lookup("tumblr.com")).toEqual(["social-media"])
    expect(pack.lookup("someone.tumblr.com")).toEqual([])
    expect(pack.lookup("site.xxx")).toEqual(["adult"])
    expect(pack.lookup("site.casino")).toEqual(["gambling"])
  })

  it("leaves well-known benign domains uncategorised", () => {
    for (const host of [
      "archive.org",
      "virustotal.com",
      "exploit-db.com",
      "abuse.ch",
      "nasa.gov",
      "fc2.com",
      "yandex.ru",
    ]) {
      expect({ host, categories: pack.lookup(host) }).toEqual({ host, categories: [] })
    }
  })

  it("stays within the size budget", () => {
    expect(bytes.byteLength).toBeLessThan(8 * 1024 * 1024)
  })
})

describe("pinned inputs", async () => {
  const lock = SourcesLock.parse(JSON.parse(await readFile(join(ROOT, "sources.lock.json"), "utf8")))

  it("keeps licence copies identical to the upstream files at the pinned commits", async () => {
    for (const repository of lock.repositories) {
      expect(sha256Hex(await readFile(join(ROOT, repository.licenceFile.copy)))).toBe(repository.licenceFile.sha256)
    }
  })

  it("keeps the bundled Public Suffix List snapshot and Wikidata seed unmodified", async () => {
    expect(sha256Hex(await readFile(join(ROOT, lock.publicSuffixList.file)))).toBe(lock.publicSuffixList.sha256)
    expect(sha256Hex(await readFile(join(ROOT, lock.wikidata.seed)))).toBe(lock.wikidata.sha256)
    expect(
      (await readFile(join(ROOT, lock.publicSuffixList.licenceCopy), "utf8")).startsWith(
        "Mozilla Public License Version 2.0",
      ),
    ).toBe(true)
  })

  it("pins every source to a commit and only uses permitted licences", () => {
    expect(lock.repositories.map((repository) => repository.licence).sort()).toEqual(["MIT", "Unlicense"])
    expect(lock.lists.every((list) => /^[0-9a-f]{64}$/.test(list.sha256))).toBe(true)
  })
})
