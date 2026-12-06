import { normaliseCategoryIds } from "./categories"
import { classifyLookupHost, hostSuffixes, isEqualOrUnder, lenientLookupHost } from "./host"
import type { CategoryPack } from "./pack-types"
import { hostMatches, toAsciiHost, urlHostname } from "./policy-host"
import { EMPTY_SAFETY_NET, type SafetyNet } from "./safety-net"

export type PolicyMode = "blocklist" | "allowlist"
export type PolicyEnforcement = "enforce" | "observe"

export interface PolicyInput {
  readonly enabled: boolean
  readonly mode: PolicyMode
  readonly enforcement: PolicyEnforcement
  readonly allowedDomains: readonly string[]
  readonly blockedDomains: readonly string[]
  readonly enabledCategories: readonly string[]
  readonly safetyNet?: SafetyNet
  readonly pack?: CategoryPack | null
  readonly threatFeed?: CategoryPack | null
}

export type DecisionReason =
  | { readonly kind: "custom_domain" }
  | { readonly kind: "category"; readonly category: string }
  | { readonly kind: "threat_feed" }
  | { readonly kind: "not_allowlisted" }
  | { readonly kind: "unrecognised_host" }

export type Decision =
  | { readonly outcome: "allow" }
  | { readonly outcome: "block"; readonly reason: DecisionReason }
  | { readonly outcome: "would_block"; readonly reason: DecisionReason }

export type AllowBasis = "disabled" | "invalid_host" | "allowed_domain" | "safety_net" | "no_match"

export interface HostExplanation {
  readonly host: string | null
  readonly decision: Decision
  readonly allowBasis: AllowBasis | null
  readonly matchedPattern: string | null
  readonly categories: readonly string[]
  readonly safetyNet: boolean
  readonly threatFeed: boolean
}

export const DENIAL_CODES = [
  "policy",
  "category",
  "threat_feed",
  "unrecognised_host",
  "categories_unavailable",
  "threat_feed_unavailable",
] as const

export type DenialCode = (typeof DENIAL_CODES)[number]

export interface MissingPacks {
  readonly categories: boolean
  readonly threatFeed: boolean
}

export function reasonDetail(reason: DecisionReason): DenialCode {
  if (reason.kind === "category") return "category"
  if (reason.kind === "threat_feed") return "threat_feed"
  if (reason.kind === "unrecognised_host") return "unrecognised_host"
  return "policy"
}

export function reasonCategoryId(reason: DecisionReason): string | null {
  return reason.kind === "category" ? reason.category : null
}

function packCategories(pack: CategoryPack | null | undefined, host: string): string[] {
  return pack ? pack.lookup(host) : []
}

function enabledCategoryMatch(input: PolicyInput, host: string): string | null {
  const pack = input.pack
  if (!pack) return null
  const enabledMask = pack.maskOf(normaliseCategoryIds(input.enabledCategories))
  const [first] = pack.categoriesOf((pack.lookupMask(host) & enabledMask) >>> 0)
  return first ?? null
}

function coveringSafetyNetDomain(safetyNet: SafetyNet, host: string): string | null {
  const normalised = lenientLookupHost(host)
  if (normalised === null) return null
  return hostSuffixes(normalised).find((suffix) => safetyNet.domains.has(suffix)) ?? null
}

function threatFeedMatches(input: PolicyInput, safetyNet: SafetyNet, host: string): boolean {
  const feed = input.threatFeed
  if (!feed) return false
  const domain = coveringSafetyNetDomain(safetyNet, host)
  if (domain === null) return feed.lookupMask(host) !== 0
  return feed.lookupMaskWhere(host, (suffix) => suffix !== domain && isEqualOrUnder(suffix, domain)) !== 0
}

function listingActive(input: PolicyInput): boolean {
  const pack = input.pack
  const categoriesActive = pack
    ? pack.maskOf(normaliseCategoryIds(input.enabledCategories)) !== 0
    : input.enabledCategories.length > 0
  return categoriesActive || Boolean(input.threatFeed)
}

function withEnforcement(input: PolicyInput, reason: DecisionReason): Decision {
  return input.enforcement === "observe" ? { outcome: "would_block", reason } : { outcome: "block", reason }
}

const ALLOW: Decision = Object.freeze({ outcome: "allow" })

export function explainHost(input: PolicyInput, rawHost: string): HostExplanation {
  const safetyNet = input.safetyNet ?? EMPTY_SAFETY_NET
  const host = toAsciiHost(rawHost)
  const empty = { matchedPattern: null, categories: [], safetyNet: false, threatFeed: false }
  if (host === "") return { host: null, decision: ALLOW, allowBasis: "invalid_host", ...empty }
  const covered = safetyNet.covers(host)
  const facts = {
    categories: covered ? [] : packCategories(input.pack, host),
    safetyNet: covered,
    threatFeed: threatFeedMatches(input, safetyNet, host),
  }
  if (!input.enabled) return { host, decision: ALLOW, allowBasis: "disabled", matchedPattern: null, ...facts }
  const allowed = input.allowedDomains.find((pattern) => hostMatches(host, pattern))
  if (allowed !== undefined) {
    return { host, decision: ALLOW, allowBasis: "allowed_domain", matchedPattern: allowed, ...facts }
  }
  const blocked = input.blockedDomains.find((pattern) => hostMatches(host, pattern))
  if (blocked !== undefined) {
    return {
      host,
      decision: withEnforcement(input, { kind: "custom_domain" }),
      allowBasis: null,
      matchedPattern: blocked,
      ...facts,
    }
  }
  if (classifyLookupHost(host).kind === "unrecognised" && listingActive(input)) {
    return {
      host,
      decision: withEnforcement(input, { kind: "unrecognised_host" }),
      allowBasis: null,
      matchedPattern: null,
      ...facts,
    }
  }
  const category = covered ? null : enabledCategoryMatch(input, host)
  const reason: DecisionReason | null =
    category !== null
      ? { kind: "category", category }
      : facts.threatFeed
        ? { kind: "threat_feed" }
        : input.mode === "allowlist"
          ? { kind: "not_allowlisted" }
          : null
  if (reason !== null) {
    return { host, decision: withEnforcement(input, reason), allowBasis: null, matchedPattern: null, ...facts }
  }
  return {
    host,
    decision: ALLOW,
    allowBasis: covered ? "safety_net" : "no_match",
    matchedPattern: null,
    ...facts,
  }
}

export function decide(input: PolicyInput, host: string): Decision {
  return explainHost(input, host).decision
}

export function decideUrl(input: PolicyInput, url: string): Decision {
  const host = urlHostname(url)
  return host === null ? ALLOW : decide(input, host)
}

export function unavailableDetail(
  host: string,
  allowedDomains: readonly string[],
  safetyNet: SafetyNet,
  missing: MissingPacks,
): DenialCode | null {
  if (!missing.categories && !missing.threatFeed) return null
  if (allowedDomains.some((pattern) => hostMatches(host, pattern))) return null
  const classified = classifyLookupHost(host)
  if (classified.kind === "address") return null
  const name = classified.kind === "name" ? classified.name : null
  if (missing.categories && !(name !== null && safetyNet.covers(name))) return "categories_unavailable"
  if (missing.threatFeed && !(name !== null && safetyNet.domains.has(name))) return "threat_feed_unavailable"
  return null
}
