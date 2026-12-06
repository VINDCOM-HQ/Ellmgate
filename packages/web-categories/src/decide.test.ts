import { describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { z } from "zod"
import {
  decide,
  decideUrl,
  explainHost,
  reasonCategoryId,
  reasonDetail,
  unavailableDetail,
  type PolicyInput,
} from "./decide"
import { buildThreatFeedPack, decodePack } from "./pack"
import { classifyLookupHost } from "./host"
import { hostMatches, normaliseDomainPatterns } from "./policy-host"
import { parseSafetyNet } from "./safety-net"

const RUST_FIXTURES = resolve(import.meta.dir, "..", "..", "web-category-pack", "tests", "fixtures")
const PARITY_FIXTURE = resolve(
  import.meta.dir,
  "..",
  "..",
  "platform-core",
  "src",
  "web-search",
  "parity-fixtures",
  "policy-decisions.json",
)

const Expected = z.object({
  lookups: z.array(z.object({ host: z.string(), categories: z.array(z.string()), safetyNet: z.boolean() })),
  threatFeedLookups: z.array(z.object({ host: z.string(), matched: z.boolean() })),
  decisions: z
    .array(
      z.object({
        description: z.string(),
        host: z.string(),
        enabled: z.boolean().default(true),
        mode: z.enum(["blocklist", "allowlist"]).default("blocklist"),
        enforcement: z.enum(["enforce", "observe"]).default("enforce"),
        allowedDomains: z.array(z.string()).default([]),
        blockedDomains: z.array(z.string()).default([]),
        categories: z.array(z.string()).default([]),
        threatFeed: z.boolean().default(true),
        detail: z.string().nullable(),
        categoryId: z.string().optional(),
        outcome: z.enum(["allow", "block", "would_block"]),
      }),
    )
    .optional(),
})

const ParityPolicy = z.object({
  enabled: z.boolean(),
  mode: z.enum(["blocklist", "allowlist"]).optional(),
  blockedDomains: z.array(z.string()).default([]),
  allowedDomains: z.array(z.string()).default([]),
})
const Parity = z.object({
  policies: z.record(z.string(), ParityPolicy),
  cases: z.array(z.object({ description: z.string(), policy: z.string(), url: z.string(), blocked: z.boolean() })),
})

const expected = Expected.parse(JSON.parse(await readFile(join(RUST_FIXTURES, "expected.json"), "utf8")))
const pack = decodePack(new Uint8Array(await readFile(join(RUST_FIXTURES, "tiny.pack"))))
const feed = decodePack(new Uint8Array(await readFile(join(RUST_FIXTURES, "threat-feed.pack"))))
const safetyNet = parseSafetyNet(await readFile(join(RUST_FIXTURES, "safety-net.txt"), "utf8"))

function policy(overrides: Partial<PolicyInput> = {}): PolicyInput {
  return {
    enabled: true,
    mode: "blocklist",
    enforcement: "enforce",
    allowedDomains: [],
    blockedDomains: [],
    enabledCategories: [],
    safetyNet,
    pack,
    threatFeed: feed,
    ...overrides,
  }
}

function detailOf(input: PolicyInput, host: string): string | null {
  const decision = decide(input, host)
  return decision.outcome === "allow" ? null : reasonDetail(decision.reason)
}

function categoryOf(input: PolicyInput, host: string): string | null {
  const decision = decide(input, host)
  return decision.outcome === "allow" ? null : reasonCategoryId(decision.reason)
}

describe("decide against the shared Rust fixtures", () => {
  it("blocks every fixture lookup with a category when all categories are enabled", () => {
    const all = policy({ enabledCategories: [...pack.categoryIds], threatFeed: null })
    const recognised = expected.lookups.filter((lookup) => classifyLookupHost(lookup.host).kind !== "unrecognised")
    for (const lookup of recognised) {
      const [first] = lookup.categories
      expect({
        host: lookup.host,
        detail: detailOf(all, lookup.host),
        categoryId: categoryOf(all, lookup.host),
      }).toEqual({
        host: lookup.host,
        detail: first === undefined ? null : "category",
        categoryId: first ?? null,
      })
    }
  })

  it("reports the same safety net coverage as the Rust reader", () => {
    for (const lookup of expected.lookups) {
      const explanation = explainHost(policy(), lookup.host)
      expect({ host: lookup.host, safetyNet: explanation.safetyNet }).toEqual({
        host: lookup.host,
        safetyNet: lookup.safetyNet,
      })
    }
  })

  it("matches exactly the threat feed fixture entries and blocks them outside safety net domains", () => {
    for (const lookup of expected.threatFeedLookups) {
      const safetyDomain = safetyNet.domains.has(lookup.host)
      expect({
        host: lookup.host,
        matched: feed.lookupMask(lookup.host) !== 0,
        detail: detailOf(policy(), lookup.host),
      }).toEqual({
        host: lookup.host,
        matched: lookup.matched,
        detail: lookup.matched && !safetyDomain ? "threat_feed" : null,
      })
    }
  })

  it("agrees with any shared decision cases the Rust crate publishes", () => {
    expect(expected.decisions?.length ?? 0).toBeGreaterThan(40)
    for (const item of expected.decisions ?? []) {
      const input = policy({
        enabled: item.enabled,
        mode: item.mode,
        enforcement: item.enforcement,
        allowedDomains: item.allowedDomains,
        blockedDomains: item.blockedDomains,
        enabledCategories: item.categories,
        threatFeed: item.threatFeed ? feed : null,
      })
      const decision = decide(input, item.host)
      expect({
        description: item.description,
        outcome: decision.outcome,
        detail: detailOf(input, item.host),
        categoryId: categoryOf(input, item.host),
      }).toEqual({
        description: item.description,
        outcome: item.outcome,
        detail: item.detail,
        categoryId: item.categoryId ?? null,
      })
    }
  })
})

describe("decision order", () => {
  it("names the first enabled category and ignores unknown names", () => {
    expect([
      detailOf(policy({ enabledCategories: ["adult"] }), "www.adult-fixture.test"),
      categoryOf(policy({ enabledCategories: ["adult"] }), "www.adult-fixture.test"),
    ]).toEqual(["category", "adult"])
    expect(detailOf(policy({ enabledCategories: ["gambling"] }), "adult-fixture.test")).toBeNull()
    expect([
      detailOf(policy({ enabledCategories: ["gambling"] }), "multi-fixture.test"),
      categoryOf(policy({ enabledCategories: ["gambling"] }), "multi-fixture.test"),
    ]).toEqual(["category", "gambling"])
    expect([
      detailOf(policy({ enabledCategories: ["piracy"] }), "pirate-fixture.test"),
      categoryOf(policy({ enabledCategories: ["piracy"] }), "pirate-fixture.test"),
    ]).toEqual(["category", "piracy"])
    expect(detailOf(policy({ enabledCategories: ["torrents", "hate-speech"] }), "pirate-fixture.test")).toBeNull()
  })

  it("lets the admin allow list win over custom blocks, categories and threat feeds", () => {
    const input = policy({
      allowedDomains: ["adult-fixture.test", "evil-feed.test"],
      blockedDomains: ["adult-fixture.test"],
      enabledCategories: ["adult"],
    })
    const explanation = explainHost(input, "adult-fixture.test")
    expect(explanation.decision).toEqual({ outcome: "allow" })
    expect(explanation.allowBasis).toBe("allowed_domain")
    expect(explanation.matchedPattern).toBe("adult-fixture.test")
    expect(decide(input, "cdn.evil-feed.test")).toEqual({ outcome: "allow" })
  })

  it("applies custom blocks even under the safety net", () => {
    const input = policy({ blockedDomains: ["safe-fixture.test"], enabledCategories: ["malware"] })
    expect(decide(input, "blocked.safe-fixture.test")).toEqual({
      outcome: "block",
      reason: { kind: "custom_domain" },
    })
    expect(detailOf(input, "blocked.safe-fixture.test")).toBe("policy")
  })

  it("skips bundled categories under the safety net", () => {
    const explanation = explainHost(policy({ enabledCategories: ["malware"] }), "blocked.safe-fixture.test")
    expect(explanation.decision).toEqual({ outcome: "allow" })
    expect(explanation.allowBasis).toBe("safety_net")
    expect(explanation.categories).toEqual([])
  })

  it("still applies threat feeds under the safety net but never to a safety net domain itself", () => {
    const feedPack = decodePack(buildThreatFeedPack(["evil.safe-fixture.test", "safe-fixture.test"]).bytes)
    const input = policy({ threatFeed: feedPack })
    expect(detailOf(input, "evil.safe-fixture.test")).toBe("threat_feed")
    expect(detailOf(input, "safe-fixture.test")).toBeNull()
    expect(detailOf(input, "www.safe-fixture.test")).toBeNull()
  })

  it("ignores threat feed entries at or above the covering safety net domain", async () => {
    const { encodePack } = await import("./pack")
    const { domainHash } = await import("./hash")
    const feedPack = decodePack(
      encodePack(
        ["threat-feed"],
        [
          { hash: domainHash("safe-fixture.test"), categories: 1, exact: false },
          { hash: domainHash("test"), categories: 1, exact: false },
        ],
      ),
    )
    const input = policy({ threatFeed: feedPack })
    expect(detailOf(input, "deep.safe-fixture.test")).toBeNull()
    expect(detailOf(input, "unlisted.test")).toBe("threat_feed")
  })

  it("keeps allowlist mode in force for safety net hosts", () => {
    const input = policy({ mode: "allowlist", allowedDomains: ["docs.example"] })
    expect(detailOf(input, "safe-fixture.test")).toBe("policy")
    expect(decide(input, "safe-fixture.test")).toEqual({ outcome: "block", reason: { kind: "not_allowlisted" } })
    expect(decide(input, "docs.example")).toEqual({ outcome: "allow" })
  })

  it("records would-block in observe mode", () => {
    expect(decide(policy({ enforcement: "observe", enabledCategories: ["adult"] }), "adult-fixture.test")).toEqual({
      outcome: "would_block",
      reason: { kind: "category", category: "adult" },
    })
  })

  it("allows everything when the policy is disabled and ignores unparseable hosts", () => {
    expect(decide(policy({ enabled: false, blockedDomains: ["adult-fixture.test"] }), "adult-fixture.test")).toEqual({
      outcome: "allow",
    })
    expect(explainHost(policy(), "").allowBasis).toBe("invalid_host")
    expect(decideUrl(policy(), "not a url")).toEqual({ outcome: "allow" })
    expect([
      detailOf(policy({ enabledCategories: ["adult"] }), "adult-fixture.test"),
      categoryOf(policy({ enabledCategories: ["adult"] }), "adult-fixture.test"),
    ]).toEqual(["category", "adult"])
  })

  it("decides by URL host", () => {
    expect(decideUrl(policy({ enabledCategories: ["adult"] }), "https://WWW.adult-fixture.test./x?y")).toEqual({
      outcome: "block",
      reason: { kind: "category", category: "adult" },
    })
  })
})

describe("domain pattern matching parity", () => {
  it("matches the gateway policy parity fixtures", async () => {
    const parity = Parity.parse(JSON.parse(await readFile(PARITY_FIXTURE, "utf8")))
    for (const item of parity.cases) {
      const source = parity.policies[item.policy]
      if (!source) throw new Error(`missing parity policy ${item.policy}`)
      const input = policy({
        enabled: source.enabled,
        mode: source.mode ?? "blocklist",
        blockedDomains: normaliseDomainPatterns(source.blockedDomains),
        allowedDomains: normaliseDomainPatterns(source.allowedDomains),
        pack: null,
        threatFeed: null,
      })
      expect({ description: item.description, blocked: decideUrl(input, item.url).outcome === "block" }).toEqual({
        description: item.description,
        blocked: item.blocked,
      })
    }
  })

  it("treats a bare pattern as covering subdomains and a wildcard as subdomains only", () => {
    expect(hostMatches("a.example.com", "example.com")).toBe(true)
    expect(hostMatches("example.com", "*.example.com")).toBe(false)
    expect(hostMatches("notexample.com", "example.com")).toBe(false)
  })
})

describe("unavailableDetail", () => {
  const categories = { categories: true, threatFeed: false }
  const feedOnly = { categories: false, threatFeed: true }

  it("fails closed for hosts with underscore or edge hyphen labels and unrecognised hosts", () => {
    for (const host of [
      "unlisted.example",
      "x_y.unlisted.example",
      "-x.unlisted.example",
      "x-.unlisted.example",
      "a..b.example",
      "bad host.test",
    ]) {
      expect({ host, detail: unavailableDetail(host, [], safetyNet, categories) }).toEqual({
        host,
        detail: "categories_unavailable",
      })
      expect({ host, detail: unavailableDetail(host, [], safetyNet, feedOnly) }).toEqual({
        host,
        detail: "threat_feed_unavailable",
      })
    }
  })

  it("respects the safety net, allowed domains and addresses", () => {
    const both = { categories: true, threatFeed: true }
    expect(unavailableDetail("x_y.safe-fixture.test", [], safetyNet, both)).toBe("threat_feed_unavailable")
    expect(unavailableDetail("safe-fixture.test", [], safetyNet, both)).toBeNull()
    expect(unavailableDetail("x_y.unlisted.example", ["unlisted.example"], safetyNet, both)).toBeNull()
    expect(unavailableDetail("93.184.216.34", [], safetyNet, both)).toBeNull()
    expect(
      unavailableDetail("x_y.unlisted.example", [], safetyNet, { categories: false, threatFeed: false }),
    ).toBeNull()
  })
})
