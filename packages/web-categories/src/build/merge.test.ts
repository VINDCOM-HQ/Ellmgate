import { describe, expect, it } from "bun:test"
import { CATEGORY_IDS, type CategoryId } from "../categories"
import { domainHash } from "../hash"
import { decodePack, encodePack } from "../pack"
import { EMPTY_SAFETY_NET, parseSafetyNet } from "../safety-net"
import type { CuratedDomain, HashedEntry } from "./curated"
import { mergeCategoryData, type Contribution, type MergeInput } from "./merge"

function contribution(category: CategoryId, domains: readonly (string | [string, boolean])[]): Contribution {
  return {
    sourceId: `test-${category}`,
    category,
    domains: domains.map((item) =>
      typeof item === "string" ? { domain: item, exact: false } : { domain: item[0], exact: item[1] },
    ),
  }
}

function input(overrides: Partial<MergeInput>): MergeInput {
  return {
    categoryIds: CATEGORY_IDS,
    contributions: [],
    tldRules: [],
    hashedAdds: new Map(),
    hashedRemoves: new Map(),
    exclusions: [],
    safetyNet: EMPTY_SAFETY_NET,
    ...overrides,
  }
}

function lookupAfterMerge(merge: MergeInput, host: string): string[] {
  return decodePack(encodePack(CATEGORY_IDS, mergeCategoryData(merge).entries)).lookup(host)
}

describe("mergeCategoryData", () => {
  it("removes entries already covered by a whole-domain ancestor with the same categories", () => {
    const result = mergeCategoryData(
      input({ contributions: [contribution("adult", ["example.test", "a.example.test", "b.a.example.test"])] }),
    )
    expect([...result.plaintextDomains.keys()]).toEqual(["example.test"])
    expect(result.stats.suffixDeduped).toBe(2)
  })

  it("keeps descendants of an EXACT ancestor", () => {
    const result = mergeCategoryData(
      input({ contributions: [contribution("adult", [["example.test", true], "a.example.test"])] }),
    )
    expect([...result.plaintextDomains.keys()].sort()).toEqual(["a.example.test", "example.test"])
  })

  it("keeps only the categories an ancestor does not already cover", () => {
    const merge = input({
      contributions: [
        contribution("adult", ["example.test", "a.example.test"]),
        contribution("gambling", ["a.example.test"]),
      ],
    })
    const result = mergeCategoryData(merge)
    expect(result.plaintextDomains.get("a.example.test")).toEqual({ mask: 2, exact: false })
    expect(lookupAfterMerge(merge, "a.example.test")).toEqual(["adult", "gambling"])
  })

  it("combines duplicate domains across sources and keeps EXACT only when every source is exact", () => {
    const result = mergeCategoryData(
      input({ contributions: [contribution("adult", [["dup.test", true]]), contribution("malware", ["dup.test"])] }),
    )
    expect(result.plaintextDomains.get("dup.test")).toEqual({ mask: 1 | 16, exact: false })
  })

  it("uses TLD rules to cover every domain under the TLD", () => {
    const merge = input({
      contributions: [contribution("adult", ["site.xxx"])],
      tldRules: [{ tld: "xxx", category: "adult", registry: "r", use: "u" }],
    })
    const result = mergeCategoryData(merge)
    expect([...result.plaintextDomains.keys()]).toEqual(["xxx"])
    expect(lookupAfterMerge(merge, "anything.xxx")).toEqual(["adult"])
  })

  it("drops entries equal to or under a safety net domain", () => {
    const merge = input({
      contributions: [contribution("malware", ["github.com", "evil.github.com", "evil.test"])],
      safetyNet: parseSafetyNet("github.com\n"),
    })
    const result = mergeCategoryData(merge)
    expect([...result.plaintextDomains.keys()]).toEqual(["evil.test"])
    expect(result.stats.safetyNetRemoved).toBe(2)
  })

  it("applies subtree and exact exclusions", () => {
    const exclusions: CuratedDomain[] = [
      { domain: "research.test", exact: false },
      { domain: "portal.test", exact: true },
    ]
    const result = mergeCategoryData(
      input({
        contributions: [
          contribution("adult", ["research.test", "x.research.test", "portal.test", "video.portal.test"]),
        ],
        exclusions,
      }),
    )
    expect([...result.plaintextDomains.keys()]).toEqual(["video.portal.test"])
    expect(result.stats.excluded).toBe(3)
  })

  it("adds and removes hashed curated entries", () => {
    const adds = new Map<CategoryId, HashedEntry[]>([
      ["piracy", [{ hash: domainHash("pirate.test"), exact: false }]],
      ["drugs", [{ hash: domainHash("exact.test"), exact: true }]],
    ])
    const removes = new Map<CategoryId, HashedEntry[]>([["adult", [{ hash: domainHash("fp.test"), exact: false }]]])
    const merge = input({
      contributions: [contribution("adult", ["fp.test", "kept.test"]), contribution("gambling", ["fp.test"])],
      hashedAdds: adds,
      hashedRemoves: removes,
    })
    expect(lookupAfterMerge(merge, "sub.pirate.test")).toEqual(["piracy"])
    expect(lookupAfterMerge(merge, "exact.test")).toEqual(["drugs"])
    expect(lookupAfterMerge(merge, "sub.exact.test")).toEqual([])
    expect(lookupAfterMerge(merge, "fp.test")).toEqual(["gambling"])
    expect(lookupAfterMerge(merge, "kept.test")).toEqual(["adult"])
    const stats = mergeCategoryData(merge).stats
    expect(stats.hashedAdded).toBe(2)
    expect(stats.hashedRemoved).toBe(1)
  })

  it("lets a plaintext exclusion veto a hashed addition", () => {
    const merge = input({
      hashedAdds: new Map([["malware", [{ hash: domainHash("benign.test"), exact: false }]]]),
      exclusions: [{ domain: "benign.test", exact: false }],
    })
    expect(mergeCategoryData(merge).entries).toEqual([])
  })

  it("produces entries sorted by hash", () => {
    const result = mergeCategoryData(
      input({ contributions: [contribution("adult", ["a.test", "b.test", "c.test", "d.test"])] }),
    )
    const hashes = result.entries.map((item) => item.hash)
    expect(hashes).toEqual([...hashes].sort((a, b) => (a < b ? -1 : 1)))
  })
})
