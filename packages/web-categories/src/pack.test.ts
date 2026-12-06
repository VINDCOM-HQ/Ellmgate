import { describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  EXPECTED_LOOKUPS,
  EXPECTED_THREAT_FEED_LOOKUPS,
  FIXTURE_SAFETY_NET_TEXT,
  fixtureExpectationsJson,
  fixturePackBytes,
  fixtureThreatFeedBytes,
} from "../test/fixture-spec"
import { CATEGORY_IDS } from "./categories"
import { domainHash } from "./hash"
import {
  PACK_ENTRY_SIZE,
  PackFormatError,
  buildThreatFeedPack,
  mergeThreatFeedPacks,
  categoriseHost,
  decodePack,
  encodePack,
  packSha256,
  type PackEntry,
} from "./pack"
import { parseSafetyNet } from "./safety-net"

const RUST_FIXTURES = join(import.meta.dir, "..", "..", "web-category-pack", "tests", "fixtures")

function entry(domain: string, categories: number, exact = false): PackEntry {
  return { hash: domainHash(domain), categories, exact }
}

function tamper(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = new Uint8Array(bytes)
  copy[offset] = value
  return copy
}

describe("pack format", () => {
  it("round trips categories and entries", () => {
    const entries = [entry("one.test", 1), entry("two.test", 6, true)]
    const pack = decodePack(encodePack(["a", "b", "c"], entries))
    expect(pack.categoryIds).toEqual(["a", "b", "c"])
    expect(pack.entryCount).toBe(2)
    expect([...pack.entries()].map((item) => item.hash)).toEqual(
      [...entries].map((item) => item.hash).sort((a, b) => (a < b ? -1 : 1)),
    )
    expect(pack.lookup("one.test")).toEqual(["a"])
    expect(pack.lookup("two.test")).toEqual(["b", "c"])
  })

  it("lays out the header and 13 byte entries exactly as the contract describes", () => {
    const bytes = encodePack(["ab"], [entry("one.test", 1, true)])
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("EGCP")
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect(view.getUint16(4, true)).toBe(1)
    expect(view.getUint16(6, true)).toBe(0)
    expect(view.getUint16(8, true)).toBe(1)
    expect(view.getUint8(10)).toBe(2)
    expect(view.getUint32(13, true)).toBe(1)
    expect(view.getBigUint64(17, true)).toBe(domainHash("one.test"))
    expect(view.getUint32(25, true)).toBe(1)
    expect(view.getUint8(29)).toBe(1)
    expect(bytes.byteLength).toBe(17 + PACK_ENTRY_SIZE)
  })

  it("is deterministic regardless of input order", () => {
    const entries = [entry("a.test", 1), entry("b.test", 2), entry("c.test", 1, true)]
    const forward = encodePack(["x", "y"], entries)
    const reversed = encodePack(["x", "y"], [...entries].reverse())
    expect(packSha256(forward)).toBe(packSha256(reversed))
  })

  it("refuses duplicate hashes, empty masks and unknown category bits when writing", () => {
    expect(() => encodePack(["a"], [entry("a.test", 1), entry("a.test", 1)])).toThrow(PackFormatError)
    expect(() => encodePack(["a"], [entry("a.test", 0)])).toThrow(PackFormatError)
    expect(() => encodePack(["a"], [entry("a.test", 2)])).toThrow(PackFormatError)
    expect(() => encodePack([], [])).toThrow(PackFormatError)
    expect(() => encodePack(["a", "a"], [])).toThrow(PackFormatError)
    expect(() => encodePack(["Bad Id"], [])).toThrow(PackFormatError)
  })

  it("rejects corrupt packs when reading", () => {
    const valid = encodePack(["a"], [entry("a.test", 1), entry("b.test", 1)])
    expect(() => decodePack(tamper(valid, 0, 0x41))).toThrow("bad magic")
    expect(() => decodePack(tamper(valid, 4, 2))).toThrow("unsupported version")
    expect(() => decodePack(tamper(valid, 6, 1))).toThrow("reserved")
    expect(() => decodePack(valid.subarray(0, valid.byteLength - 1))).toThrow("entry table length")
    expect(() => decodePack(new Uint8Array([...valid, 0]))).toThrow("entry table length")
    expect(() => decodePack(valid.subarray(0, 8))).toThrow("truncated")
    const firstEntry = 10 + 2 + 4
    expect(() => decodePack(tamper(valid, firstEntry + 12, 2))).toThrow("unknown flags")
    expect(() => decodePack(tamper(valid, firstEntry + 8, 2))).toThrow("category mask")
    const swapped = new Uint8Array(valid)
    swapped.set(valid.subarray(firstEntry, firstEntry + 13), firstEntry + 13)
    swapped.set(valid.subarray(firstEntry + 13, firstEntry + 26), firstEntry)
    expect(() => decodePack(swapped)).toThrow("sorted")
  })

  it("does not keep a reference to the caller's buffer", () => {
    const bytes = encodePack(["a"], [entry("a.test", 1)])
    const pack = decodePack(bytes)
    bytes.fill(0)
    expect(pack.lookup("a.test")).toEqual(["a"])
  })
})

describe("lookup semantics", () => {
  const pack = decodePack(fixturePackBytes())
  const safetyNet = parseSafetyNet(FIXTURE_SAFETY_NET_TEXT)

  it("matches every shared expectation", () => {
    for (const expected of EXPECTED_LOOKUPS) {
      const result = categoriseHost(pack, expected.host, safetyNet)
      expect({ host: expected.host, categories: result.categories, safetyNet: result.safetyNet }).toEqual({
        host: expected.host,
        categories: [...expected.categories],
        safetyNet: expected.safetyNet,
      })
    }
  })

  it("applies EXACT entries only to the full host", () => {
    expect(pack.lookup("exact-only.test")).toEqual(["adult"])
    expect(pack.lookup("sub.exact-only.test")).toEqual([])
  })

  it("walks suffixes down to TLD rules", () => {
    expect(pack.lookup("deep.site.xxx")).toEqual(["adult"])
    expect(pack.lookup("casino")).toEqual(["gambling"])
  })

  it("ignores category matches under the safety net only when asked to", () => {
    expect(pack.lookup("blocked.safe-fixture.test")).toEqual(["malware"])
    expect(categoriseHost(pack, "blocked.safe-fixture.test", safetyNet).categories).toEqual([])
  })

  it("maps category ids to bits", () => {
    expect(pack.maskOf(["adult", "weapons", "unknown"])).toBe((1 | (1 << 8)) >>> 0)
    expect(pack.categoriesOf(pack.lookupMask("multi-fixture.test"))).toEqual(["adult", "gambling"])
  })
})

describe("threat feed packs", () => {
  it("builds a single synthetic category pack and drops invalid domains and exact safety net domains", () => {
    const safetyNet = parseSafetyNet("github.com\n")
    const result = buildThreatFeedPack(
      [
        "evil.test",
        "EVIL.test",
        { domain: "exact.test", exact: true },
        "1.2.3.4",
        "not a domain",
        "www.github.com",
        "evil.github.com",
      ],
      safetyNet,
    )
    expect(result.entryCount).toBe(3)
    expect(result.rejected).toEqual(["1.2.3.4", "not a domain"])
    expect(result.safetyNetSkipped).toBe(1)
    const pack = decodePack(result.bytes)
    expect(pack.categoryIds).toEqual(["threat-feed"])
    expect(pack.lookup("a.evil.test")).toEqual(["threat-feed"])
    expect(pack.lookup("a.exact.test")).toEqual([])
    expect(pack.lookup("evil.github.com")).toEqual(["threat-feed"])
    expect(pack.lookup("github.com")).toEqual([])
    expect(result.sha256).toBe(packSha256(result.bytes))
  })

  it("merges feed packs by hash, keeping a subdomain match unless every feed marks the entry exact", () => {
    const first = buildThreatFeedPack(["one.test", { domain: "both.test", exact: true }])
    const second = buildThreatFeedPack(["two.test", "both.test"])
    const merged = mergeThreatFeedPacks([decodePack(first.bytes), decodePack(second.bytes)])
    expect(merged.entryCount).toBe(3)
    const pack = decodePack(merged.bytes)
    expect(pack.lookupMask("sub.both.test")).not.toBe(0)
    expect(pack.lookupMask("sub.one.test")).not.toBe(0)
    expect(merged.sha256).toBe(packSha256(merged.bytes))
    expect(mergeThreatFeedPacks([decodePack(second.bytes), decodePack(first.bytes)]).sha256).toBe(merged.sha256)
  })

  it("matches the shared threat feed expectations", () => {
    const pack = decodePack(fixtureThreatFeedBytes())
    for (const expected of EXPECTED_THREAT_FEED_LOOKUPS) {
      expect({ host: expected.host, matched: pack.lookupMask(expected.host) !== 0 }).toEqual(expected)
    }
  })
})

describe("cross-language fixtures", () => {
  it("are up to date with the fixture specification", async () => {
    expect(new Uint8Array(await readFile(join(RUST_FIXTURES, "tiny.pack")))).toEqual(fixturePackBytes())
    expect(new Uint8Array(await readFile(join(RUST_FIXTURES, "threat-feed.pack")))).toEqual(fixtureThreatFeedBytes())
    expect(await readFile(join(RUST_FIXTURES, "expected.json"), "utf8")).toBe(fixtureExpectationsJson())
    expect(await readFile(join(RUST_FIXTURES, "safety-net.txt"), "utf8")).toBe(FIXTURE_SAFETY_NET_TEXT)
  })

  it("use the canonical category order", () => {
    expect(decodePack(fixturePackBytes()).categoryIds).toEqual([...CATEGORY_IDS])
  })
})
