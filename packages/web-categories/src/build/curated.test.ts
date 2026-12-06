import { describe, expect, it } from "bun:test"
import { domainHash, domainHashHex } from "../hash"
import { parsePublicSuffixList } from "../psl"
import { CurationError, parseCuratedDomains, parseExclusions, parseHashedEntries, parseTldRules } from "./curated"

const psl = parsePublicSuffixList(["com", "xxx", "bet", "// ===BEGIN PRIVATE DOMAINS===", "blogspot.com"].join("\n"))

describe("curated plaintext lists", () => {
  it("parses domains and the exact keyword", () => {
    expect(parseCuratedDomains("list", "social.test\nshared.test exact\n", psl)).toEqual([
      { domain: "social.test", exact: false },
      { domain: "shared.test", exact: true },
    ])
  })

  it("refuses unnormalised, duplicate, public suffix and private-parent entries", () => {
    expect(() => parseCuratedDomains("list", "Social.test\n", psl)).toThrow(CurationError)
    expect(() => parseCuratedDomains("list", "a.test\na.test\n", psl)).toThrow("duplicate")
    expect(() => parseCuratedDomains("list", "blogspot.com\n", psl)).toThrow(CurationError)
    expect(() => parseCuratedDomains("list", "a.test maybe\n", psl)).toThrow(CurationError)
  })
})

describe("exclusions", () => {
  it("parses subtree and exact exclusions", () => {
    expect(parseExclusions("x", "archive.test\nportal.test exact\n")).toEqual([
      { domain: "archive.test", exact: false },
      { domain: "portal.test", exact: true },
    ])
  })
})

describe("hashed entries", () => {
  it("parses hex hashes with an optional exact keyword", () => {
    const text = `${domainHashHex("a.test")}\n${domainHashHex("b.test")} exact\n`
    expect(parseHashedEntries("h", text)).toEqual([
      { hash: domainHash("a.test"), exact: false },
      { hash: domainHash("b.test"), exact: true },
    ])
  })

  it("rejects anything that is not a hash, so a plaintext name cannot slip in", () => {
    expect(() => parseHashedEntries("h", "a.test\n")).toThrow(CurationError)
    expect(() => parseHashedEntries("h", `${domainHashHex("a.test")}\n${domainHashHex("a.test")}\n`)).toThrow(
      "duplicate",
    )
  })
})

describe("TLD rules", () => {
  it("accepts top-level domains from the Public Suffix List", () => {
    const rules = parseTldRules(
      JSON.stringify({ rules: [{ tld: "xxx", category: "adult", registry: "r", use: "u" }] }),
      psl,
    )
    expect(rules.map((rule) => rule.tld)).toEqual(["xxx"])
  })

  it("rejects unknown TLDs, aliases and duplicates", () => {
    expect(() =>
      parseTldRules(JSON.stringify({ rules: [{ tld: "notatld", category: "adult", registry: "r", use: "u" }] }), psl),
    ).toThrow(CurationError)
    expect(() =>
      parseTldRules(JSON.stringify({ rules: [{ tld: "bet", category: "torrents", registry: "r", use: "u" }] }), psl),
    ).toThrow()
    expect(() =>
      parseTldRules(
        JSON.stringify({
          rules: [
            { tld: "bet", category: "gambling", registry: "r", use: "u" },
            { tld: "bet", category: "gambling", registry: "r", use: "u" },
          ],
        }),
        psl,
      ),
    ).toThrow()
  })
})
