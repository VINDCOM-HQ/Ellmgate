import { CATEGORY_IDS, type CategoryId } from "../src/categories"
import { domainHash, domainHashHex } from "../src/hash"
import { normaliseEntryDomain } from "../src/host"
import { buildThreatFeedPack, encodePack, type PackEntry } from "../src/pack"

export const FIXTURE_SAFETY_NET_TEXT = "safe-fixture.test\nfeed-safe.test\n"

interface FixtureDomain {
  readonly domain: string
  readonly categories: readonly CategoryId[]
  readonly exact: boolean
}

export const FIXTURE_DOMAINS: readonly FixtureDomain[] = [
  { domain: "adult-fixture.test", categories: ["adult"], exact: false },
  { domain: "exact-only.test", categories: ["adult"], exact: true },
  { domain: "gamble-fixture.test", categories: ["gambling"], exact: false },
  { domain: "multi-fixture.test", categories: ["adult", "gambling"], exact: false },
  { domain: "bücher-fixture.test", categories: ["social-media"], exact: false },
  { domain: "prof-fixture.test", categories: ["professional-networking"], exact: false },
  { domain: "blocked.safe-fixture.test", categories: ["malware"], exact: false },
  { domain: "pirate-fixture.test", categories: ["piracy"], exact: false },
  { domain: "extreme-fixture.test", categories: ["extremism"], exact: false },
  { domain: "drug-fixture.test", categories: ["drugs"], exact: false },
  { domain: "gun-fixture.test", categories: ["weapons"], exact: false },
  { domain: "parent-fixture.test", categories: ["malware"], exact: true },
  { domain: "child.parent-fixture.test", categories: ["gambling"], exact: false },
  { domain: "xxx", categories: ["adult"], exact: false },
  { domain: "casino", categories: ["gambling"], exact: false },
]

export interface ExpectedLookup {
  readonly host: string
  readonly categories: readonly CategoryId[]
  readonly safetyNet: boolean
}

export const EXPECTED_LOOKUPS: readonly ExpectedLookup[] = [
  { host: "adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "www.adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "deep.sub.adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "ADULT-FIXTURE.TEST.", categories: ["adult"], safetyNet: false },
  { host: "notadult-fixture.test", categories: [], safetyNet: false },
  { host: "adult-fixture.test.evil.example", categories: [], safetyNet: false },
  { host: "exact-only.test", categories: ["adult"], safetyNet: false },
  { host: "www.exact-only.test", categories: ["adult"], safetyNet: false },
  { host: "sub.exact-only.test", categories: [], safetyNet: false },
  { host: "multi-fixture.test", categories: ["adult", "gambling"], safetyNet: false },
  { host: "BÜCHER-fixture.test", categories: ["social-media"], safetyNet: false },
  { host: "xn--bcher-fixture-wob.test", categories: ["social-media"], safetyNet: false },
  { host: "news.prof-fixture.test", categories: ["professional-networking"], safetyNet: false },
  { host: "blocked.safe-fixture.test", categories: [], safetyNet: true },
  { host: "safe-fixture.test", categories: [], safetyNet: true },
  { host: "parent-fixture.test", categories: ["malware"], safetyNet: false },
  { host: "child.parent-fixture.test", categories: ["gambling"], safetyNet: false },
  { host: "other.parent-fixture.test", categories: [], safetyNet: false },
  { host: "site.xxx", categories: ["adult"], safetyNet: false },
  { host: "a.b.casino", categories: ["gambling"], safetyNet: false },
  { host: "gun-fixture.test", categories: ["weapons"], safetyNet: false },
  { host: "unlisted.example", categories: [], safetyNet: false },
  { host: "1.2.3.4", categories: [], safetyNet: false },
  { host: "[::1]", categories: [], safetyNet: false },
  { host: "", categories: [], safetyNet: false },
  { host: "bad host.test", categories: [], safetyNet: false },
  { host: "x_y.adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "-x.adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "x-.adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "a.x_y.-b.adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "www.x_y.adult-fixture.test", categories: ["adult"], safetyNet: false },
  { host: "x_y.exact-only.test", categories: [], safetyNet: false },
  { host: "_x.child.parent-fixture.test", categories: ["gambling"], safetyNet: false },
  { host: "_x.parent-fixture.test", categories: [], safetyNet: false },
  { host: "a_b.site.xxx", categories: ["adult"], safetyNet: false },
  { host: "x_y.safe-fixture.test", categories: [], safetyNet: true },
  { host: "x_y.blocked.safe-fixture.test", categories: [], safetyNet: true },
]

export const THREAT_FEED_DOMAINS = [
  { domain: "evil-feed.test", exact: false },
  { domain: "exact-feed.test", exact: true },
  { domain: "phish.safe-fixture.test", exact: false },
  { domain: "feed-safe.test", exact: false },
] as const

export const EXPECTED_THREAT_FEED_LOOKUPS = [
  { host: "evil-feed.test", matched: true },
  { host: "cdn.evil-feed.test", matched: true },
  { host: "exact-feed.test", matched: true },
  { host: "sub.exact-feed.test", matched: false },
  { host: "clean.example", matched: false },
  { host: "x_y.evil-feed.test", matched: true },
  { host: "-x.evil-feed.test", matched: true },
  { host: "x-.evil-feed.test", matched: true },
  { host: "_x.cdn.evil-feed.test", matched: true },
  { host: "x_y.exact-feed.test", matched: false },
  { host: "x_y.phish.safe-fixture.test", matched: true },
  { host: "feed-safe.test", matched: true },
] as const

export interface ExpectedDecision {
  readonly description: string
  readonly host: string
  readonly enabled?: boolean
  readonly mode?: "blocklist" | "allowlist"
  readonly enforcement?: "enforce" | "observe"
  readonly allowedDomains?: readonly string[]
  readonly blockedDomains?: readonly string[]
  readonly categories?: readonly string[]
  readonly threatFeed?: boolean
  readonly detail: string | null
  readonly categoryId?: string
  readonly outcome: "allow" | "block" | "would_block"
}

export const EXPECTED_DECISIONS: readonly ExpectedDecision[] = [
  {
    description: "a category applies to a host with an underscore label",
    host: "x_y.adult-fixture.test",
    categories: ["adult"],
    detail: "category",
    categoryId: "adult",
    outcome: "block",
  },
  {
    description: "a category applies to a host with a leading hyphen label",
    host: "-x.adult-fixture.test",
    categories: ["adult"],
    detail: "category",
    categoryId: "adult",
    outcome: "block",
  },
  {
    description: "a category applies to a host with a trailing hyphen label",
    host: "x-.adult-fixture.test",
    categories: ["adult"],
    detail: "category",
    categoryId: "adult",
    outcome: "block",
  },
  {
    description: "an exact category entry does not match an underscore subdomain",
    host: "x_y.exact-only.test",
    categories: ["adult"],
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "a threat feed applies to an underscore label directly under its entry",
    host: "x_y.evil-feed.test",
    detail: "threat_feed",
    outcome: "block",
  },
  {
    description: "a threat feed applies to a leading hyphen label under its entry",
    host: "-x.evil-feed.test",
    detail: "threat_feed",
    outcome: "block",
  },
  {
    description: "an exact threat feed entry does not match an underscore subdomain",
    host: "x_y.exact-feed.test",
    detail: null,
    outcome: "allow",
  },
  {
    description: "the safety net covers an underscore label under a safety net domain",
    host: "x_y.blocked.safe-fixture.test",
    categories: ["malware"],
    detail: null,
    outcome: "allow",
  },
  {
    description: "a threat feed still applies to an underscore label under a safety net domain",
    host: "x_y.phish.safe-fixture.test",
    categories: ["adult"],
    detail: "threat_feed",
    outcome: "block",
  },
  {
    description: "an unrecognised host fails closed while categories are active",
    host: "a..b.example",
    categories: ["adult"],
    threatFeed: false,
    detail: "unrecognised_host",
    outcome: "block",
  },
  {
    description: "an unrecognised host fails closed while a threat feed is active",
    host: "bad host.test",
    detail: "unrecognised_host",
    outcome: "block",
  },
  {
    description: "an unrecognised host is only recorded under observe",
    host: "a..b.example",
    enforcement: "observe",
    categories: ["adult"],
    detail: "unrecognised_host",
    outcome: "would_block",
  },
  {
    description: "an unrecognised host is allowed when no category or feed is active",
    host: "a..b.example",
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "an allowed domain still wins over an unrecognised host",
    host: "a..b.example",
    allowedDomains: ["b.example"],
    categories: ["adult"],
    detail: null,
    outcome: "allow",
  },
  {
    description: "a custom blocked domain keeps its own reason for an unrecognised host",
    host: "a..b.example",
    blockedDomains: ["b.example"],
    categories: ["adult"],
    detail: "policy",
    outcome: "block",
  },
  {
    description: "an allowed domain wins over a custom block and an enabled category",
    host: "adult-fixture.test",
    allowedDomains: ["adult-fixture.test"],
    blockedDomains: ["adult-fixture.test"],
    categories: ["adult"],
    detail: null,
    outcome: "allow",
  },
  {
    description: "an allowed domain wins over a threat feed entry",
    host: "cdn.evil-feed.test",
    allowedDomains: ["evil-feed.test"],
    detail: null,
    outcome: "allow",
  },
  {
    description: "a custom blocked domain blocks with the policy reason",
    host: "api.custom-block.test",
    blockedDomains: ["custom-block.test"],
    threatFeed: false,
    detail: "policy",
    outcome: "block",
  },
  {
    description: "a custom blocked domain keeps the policy reason over an enabled category",
    host: "adult-fixture.test",
    blockedDomains: ["adult-fixture.test"],
    categories: ["adult"],
    detail: "policy",
    outcome: "block",
  },
  {
    description: "a custom blocked domain still applies under the safety net",
    host: "blocked.safe-fixture.test",
    blockedDomains: ["safe-fixture.test"],
    categories: ["malware"],
    detail: "policy",
    outcome: "block",
  },
  {
    description: "the safety net skips bundled categories",
    host: "blocked.safe-fixture.test",
    categories: ["malware"],
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "a threat feed entry under a safety net domain still blocks",
    host: "phish.safe-fixture.test",
    detail: "threat_feed",
    outcome: "block",
  },
  {
    description: "a threat feed entry equal to a safety net domain is ignored",
    host: "feed-safe.test",
    detail: null,
    outcome: "allow",
  },
  {
    description: "a threat feed entry equal to a safety net domain is ignored for its subdomains",
    host: "api.feed-safe.test",
    detail: null,
    outcome: "allow",
  },
  {
    description: "allowlist mode blocks an unlisted host with the policy reason",
    host: "clean.example",
    mode: "allowlist",
    allowedDomains: ["docs.example"],
    threatFeed: false,
    detail: "policy",
    outcome: "block",
  },
  {
    description: "allowlist mode still applies to safety net hosts",
    host: "safe-fixture.test",
    mode: "allowlist",
    allowedDomains: ["docs.example"],
    threatFeed: false,
    detail: "policy",
    outcome: "block",
  },
  {
    description: "allowlist mode allows a listed host",
    host: "api.docs.example",
    mode: "allowlist",
    allowedDomains: ["docs.example"],
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "observe mode records a category match",
    host: "adult-fixture.test",
    enforcement: "observe",
    categories: ["adult"],
    detail: "category",
    categoryId: "adult",
    outcome: "would_block",
  },
  {
    description: "observe mode records a threat feed match",
    host: "cdn.evil-feed.test",
    enforcement: "observe",
    detail: "threat_feed",
    outcome: "would_block",
  },
  {
    description: "observe mode records a custom blocked domain",
    host: "custom-block.test",
    enforcement: "observe",
    blockedDomains: ["custom-block.test"],
    threatFeed: false,
    detail: "policy",
    outcome: "would_block",
  },
  {
    description: "observe mode records an allowlist miss",
    host: "clean.example",
    mode: "allowlist",
    enforcement: "observe",
    allowedDomains: ["docs.example"],
    threatFeed: false,
    detail: "policy",
    outcome: "would_block",
  },
  {
    description: "a disabled policy allows a custom blocked domain",
    host: "custom-block.test",
    enabled: false,
    blockedDomains: ["custom-block.test"],
    detail: null,
    outcome: "allow",
  },
  {
    description: "a disabled policy allows an enabled category even in allowlist mode",
    host: "adult-fixture.test",
    enabled: false,
    mode: "allowlist",
    categories: ["adult"],
    detail: null,
    outcome: "allow",
  },
  {
    description: "a disabled policy allows a threat feed entry",
    host: "cdn.evil-feed.test",
    enabled: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "the piracy id blocks a piracy host",
    host: "pirate-fixture.test",
    categories: ["piracy"],
    threatFeed: false,
    detail: "category",
    categoryId: "piracy",
    outcome: "block",
  },
  {
    description: "the extremism id blocks an extremism host",
    host: "extreme-fixture.test",
    categories: ["extremism"],
    threatFeed: false,
    detail: "category",
    categoryId: "extremism",
    outcome: "block",
  },
  {
    description: "an unknown category name enables nothing",
    host: "pirate-fixture.test",
    categories: ["torrents"],
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "category ids are matched without regard to case",
    host: "gamble-fixture.test",
    categories: ["GAMBLING"],
    threatFeed: false,
    detail: "category",
    categoryId: "gambling",
    outcome: "block",
  },
  {
    description: "an unknown category id enables nothing",
    host: "adult-fixture.test",
    categories: ["retired-category"],
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "only unknown category ids never make an unrecognised host fail closed",
    host: "a..b.example",
    categories: ["retired-category"],
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "an absent mode is a blocklist",
    host: "clean.example",
    allowedDomains: ["docs.example"],
    categories: ["adult"],
    threatFeed: false,
    detail: null,
    outcome: "allow",
  },
  {
    description: "an absent mode still blocks an enabled category",
    host: "gun-fixture.test",
    categories: ["weapons"],
    threatFeed: false,
    detail: "category",
    categoryId: "weapons",
    outcome: "block",
  },
  {
    description: "an IP literal is not treated as an unrecognised host",
    host: "93.184.216.34",
    categories: ["adult"],
    detail: null,
    outcome: "allow",
  },
]

export const HASH_VECTORS = ["example.com", "xxx", "xn--bcher-kva.de", "adult-fixture.test"].map((domain) => ({
  domain,
  hash: domainHashHex(domain),
}))

function entryOf(item: FixtureDomain): PackEntry {
  const domain = item.domain.includes(".") ? normaliseEntryDomain(item.domain) : item.domain
  if (domain === null) throw new Error(`Invalid fixture domain ${item.domain}`)
  const mask = item.categories.reduce((result, id) => (result | (1 << CATEGORY_IDS.indexOf(id))) >>> 0, 0)
  return { hash: domainHash(domain), categories: mask, exact: item.exact }
}

export function fixturePackBytes(): Uint8Array<ArrayBuffer> {
  return encodePack(CATEGORY_IDS, FIXTURE_DOMAINS.map(entryOf))
}

export function fixtureThreatFeedBytes(): Uint8Array<ArrayBuffer> {
  return buildThreatFeedPack(THREAT_FEED_DOMAINS).bytes
}

export function fixtureExpectationsJson(): string {
  const document = {
    categoryIds: CATEGORY_IDS,
    hashVectors: HASH_VECTORS,
    lookups: EXPECTED_LOOKUPS,
    threatFeedLookups: EXPECTED_THREAT_FEED_LOOKUPS,
    decisions: EXPECTED_DECISIONS,
  }
  return `${JSON.stringify(document, null, 2)}\n`
}
