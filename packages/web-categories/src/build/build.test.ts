import { describe, expect, it } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { domainHashHex, sha256Hex } from "../hash"
import { decodePack } from "../pack"
import { buildCategoryPack, IntegrityError, type PackageFiles } from "./build"
import { createCachedFetcher } from "./node-io"

const COMMIT = "a".repeat(40)
const LICENCE = "MIT licence text"
const PSL = ["com", "test", "xxx", "// ===BEGIN PRIVATE DOMAINS===", "blogspot.com"].join("\n")
const SEED = "qid\tlabel\thost\nQ1\tSocial\tsocial.test\n"
const ADULT_LIST = "adult-one.test\nadult-two.test\nsub.adult-one.test\ngithub.com\n"
const GAMBLING_HOSTS = "0.0.0.0 bet-one.test\n0.0.0.0 www.bet-two.test\n"

function lockFor(adultSha: string, gamblingSha: string): string {
  return JSON.stringify({
    snapshot: { date: "2026-09-28", revision: 1 },
    repositories: [
      {
        id: "upstream",
        name: "Upstream lists",
        repo: "example/lists",
        commit: COMMIT,
        committedAt: "2026-09-01T00:00:00Z",
        licence: "MIT",
        licenceFile: { path: "LICENSE", sha256: sha256Hex(LICENCE), copy: "licences/upstream.txt" },
        provenance: "test",
      },
    ],
    lists: [
      { id: "adult", repository: "upstream", path: "adult", format: "domains", category: "adult", sha256: adultSha },
      {
        id: "gambling",
        repository: "upstream",
        path: "gambling",
        format: "hosts",
        category: "gambling",
        sha256: gamblingSha,
      },
    ],
    publicSuffixList: {
      repo: "publicsuffix/list",
      commit: COMMIT,
      path: "public_suffix_list.dat",
      file: "data/psl.dat",
      sha256: sha256Hex(PSL),
      licence: "MPL-2.0",
      licenceCopy: "licences/mpl.txt",
    },
    wikidata: {
      licence: "CC0-1.0",
      endpoint: "https://query.wikidata.org/sparql",
      query: "SELECT",
      retrievedAt: "2026-09-28T00:00:00Z",
      seed: "curated/seed.tsv",
      sha256: sha256Hex(SEED),
    },
  })
}

const OTHER_CATEGORY_ADDS: Record<string, string> = {
  "curated/hashed/malware.add.txt": `${domainHashHex("malware.test")}\n`,
  "curated/hashed/piracy.add.txt": `${domainHashHex("pirate.test")}\n`,
  "curated/hashed/extremism.add.txt": `${domainHashHex("extreme.test")}\n`,
  "curated/hashed/drugs.add.txt": `${domainHashHex("drug.test")}\n`,
  "curated/hashed/weapons.add.txt": `${domainHashHex("gun.test")} exact\n`,
}

function packageFiles(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    "sources.lock.json": lockFor(sha256Hex(ADULT_LIST), sha256Hex(GAMBLING_HOSTS)),
    "licences/upstream.txt": LICENCE,
    "data/psl.dat": PSL,
    "curated/seed.tsv": SEED,
    "curated/social-media.txt": "social.test\nshared-host.test exact\n",
    "curated/professional-networking.txt": "prof.test\n",
    "curated/tld-rules.json": JSON.stringify({ rules: [{ tld: "xxx", category: "adult", registry: "r", use: "u" }] }),
    "curated/exclusions.txt": "adult-two.test\n",
    "safety-net.txt": "github.com\n",
    ...OTHER_CATEGORY_ADDS,
    ...overrides,
  }
}

function memoryFiles(files: Record<string, string>): PackageFiles {
  return {
    readText: async (path) => {
      const value = files[path]
      if (value === undefined) throw new Error(`missing ${path}`)
      return value
    },
    readBytes: async (path) => {
      const value = files[path]
      if (value === undefined) throw new Error(`missing ${path}`)
      return new TextEncoder().encode(value)
    },
    exists: async (path) => files[path] !== undefined,
  }
}

function upstream(overrides: Record<string, string> = {}): (url: string) => Promise<Uint8Array> {
  const served: Record<string, string> = {
    [`https://raw.githubusercontent.com/example/lists/${COMMIT}/LICENSE`]: LICENCE,
    [`https://raw.githubusercontent.com/example/lists/${COMMIT}/adult`]: ADULT_LIST,
    [`https://raw.githubusercontent.com/example/lists/${COMMIT}/gambling`]: GAMBLING_HOSTS,
    ...overrides,
  }
  return async (url) => {
    const body = served[url]
    if (body === undefined) throw new Error(`unexpected download ${url}`)
    return new TextEncoder().encode(body)
  }
}

async function build(files: Record<string, string>, download = upstream(), allowChurn = true) {
  const cache = await mkdtemp(join(tmpdir(), "web-categories-"))
  return buildCategoryPack({ files: memoryFiles(files), fetchBytes: createCachedFetcher(cache, download), allowChurn })
}

describe("buildCategoryPack", () => {
  it("builds a pack from pinned sources, curation, TLD rules, exclusions and the safety net", async () => {
    const result = await build(packageFiles())
    expect(result.failures).toEqual([])
    const pack = decodePack(result.pack)
    expect(pack.lookup("x.adult-one.test")).toEqual(["adult"])
    expect(pack.lookup("adult-two.test")).toEqual([])
    expect(pack.lookup("github.com")).toEqual([])
    expect(pack.lookup("bet-two.test")).toEqual(["gambling"])
    expect(pack.lookup("sub.bet-one.test")).toEqual([])
    expect(pack.lookup("site.xxx")).toEqual(["adult"])
    expect(pack.lookup("social.test")).toEqual(["social-media"])
    expect(pack.lookup("blog.shared-host.test")).toEqual([])
    expect(pack.lookup("gun.test")).toEqual(["weapons"])
    expect(result.manifest.sha256).toBe(sha256Hex(result.pack))
    expect(result.manifest.version).toBe("2026.09.28-1")
    expect(result.manifest.categories.find((category) => category.id === "adult")?.count).toBe(2)
    expect(result.merge.safetyNetRemoved).toBe(1)
    expect(result.merge.excluded).toBe(1)
  })

  it("is deterministic: the same inputs produce identical bytes and manifest", async () => {
    const first = await build(packageFiles())
    const second = await build(packageFiles())
    expect(Buffer.from(first.pack).equals(Buffer.from(second.pack))).toBe(true)
    expect(first.manifestText).toBe(second.manifestText)
  })

  it("fails when a downloaded source does not match its pinned sha256", async () => {
    const tampered = upstream({ [`https://raw.githubusercontent.com/example/lists/${COMMIT}/adult`]: "evil.test\n" })
    await expect(build(packageFiles(), tampered)).rejects.toBeInstanceOf(IntegrityError)
  })

  it("fails when the upstream licence file changed", async () => {
    const relicensed = upstream({ [`https://raw.githubusercontent.com/example/lists/${COMMIT}/LICENSE`]: "GPL" })
    await expect(build(packageFiles(), relicensed)).rejects.toBeInstanceOf(IntegrityError)
  })

  it("fails when the committed licence copy or PSL snapshot was edited", async () => {
    await expect(build(packageFiles({ "licences/upstream.txt": "edited" }))).rejects.toBeInstanceOf(IntegrityError)
    await expect(build(packageFiles({ "data/psl.dat": `${PSL}\nexample` }))).rejects.toBeInstanceOf(IntegrityError)
  })

  it("gates a hashed entry that equals a safety net domain", async () => {
    const result = await build(packageFiles({ "curated/hashed/adult.add.txt": `${domainHashHex("github.com")}\n` }))
    expect(result.failures.map((failure) => failure.gate)).toContain("safety-net")
  })

  it("gates a hashed entry that is a PSL private-section parent", async () => {
    const result = await build(packageFiles({ "curated/hashed/adult.add.txt": `${domainHashHex("blogspot.com")}\n` }))
    expect(result.failures.map((failure) => failure.gate)).toContain("public-suffix")
  })

  it("gates churn against the committed manifest unless allowed", async () => {
    const first = await build(packageFiles())
    const withManifest = packageFiles({ "pack/manifest.json": first.manifestText })
    const shrunk = { ...withManifest, "curated/social-media.txt": "social.test\n" }
    const blocked = await build(shrunk, upstream(), false)
    expect(blocked.failures.map((failure) => failure.gate)).toContain("churn")
    const allowed = await build(shrunk, upstream(), true)
    expect(allowed.failures).toEqual([])
  })

  it("requires the explicit flag when there is no committed manifest", async () => {
    const result = await build(packageFiles(), upstream(), false)
    expect(result.failures.map((failure) => failure.gate)).toEqual(["churn"])
  })

  it("refuses malformed curated input", async () => {
    await expect(build(packageFiles({ "curated/social-media.txt": "Not Valid\n" }))).rejects.toThrow()
    await expect(build(packageFiles({ "curated/hashed/drugs.add.txt": "plain.example\n" }))).rejects.toThrow()
  })
})
