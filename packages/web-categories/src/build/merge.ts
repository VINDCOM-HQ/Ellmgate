import type { CategoryId } from "../categories"
import { domainHash } from "../hash"
import { hostSuffixes, isEqualOrUnder } from "../host"
import type { PackEntry } from "../pack"
import type { SafetyNet } from "../safety-net"
import type { CuratedDomain, HashedEntry, TldRule } from "./curated"
import type { ParsedDomain } from "./parse"

export interface Contribution {
  readonly sourceId: string
  readonly category: CategoryId
  readonly domains: readonly ParsedDomain[]
}

export interface MergeInput {
  readonly categoryIds: readonly CategoryId[]
  readonly contributions: readonly Contribution[]
  readonly tldRules: readonly TldRule[]
  readonly hashedAdds: ReadonlyMap<CategoryId, readonly HashedEntry[]>
  readonly hashedRemoves: ReadonlyMap<CategoryId, readonly HashedEntry[]>
  readonly exclusions: readonly CuratedDomain[]
  readonly safetyNet: SafetyNet
}

export interface MergeStats {
  readonly uniqueDomains: number
  readonly excluded: number
  readonly safetyNetRemoved: number
  readonly suffixDeduped: number
  readonly hashCollisions: number
  readonly hashedAdded: number
  readonly hashedRemoved: number
}

export interface MergeResult {
  readonly entries: readonly PackEntry[]
  readonly plaintextDomains: ReadonlyMap<string, DomainRecord>
  readonly stats: MergeStats
}

export interface DomainRecord {
  readonly mask: number
  readonly exact: boolean
}

function bitOf(categoryIds: readonly CategoryId[], category: CategoryId): number {
  const index = categoryIds.indexOf(category)
  if (index < 0) throw new Error(`Category ${category} is not in the pack category table`)
  return (1 << index) >>> 0
}

function combine(existing: DomainRecord | undefined, mask: number, exact: boolean): DomainRecord {
  if (!existing) return { mask, exact }
  return { mask: (existing.mask | mask) >>> 0, exact: existing.exact && exact }
}

function collectDomains(input: MergeInput): Map<string, DomainRecord> {
  const records = new Map<string, DomainRecord>()
  for (const contribution of input.contributions) {
    const bit = bitOf(input.categoryIds, contribution.category)
    for (const { domain, exact } of contribution.domains) {
      records.set(domain, combine(records.get(domain), bit, exact))
    }
  }
  for (const rule of input.tldRules) {
    records.set(rule.tld, combine(records.get(rule.tld), bitOf(input.categoryIds, rule.category), false))
  }
  return records
}

function isExcluded(domain: string, exclusions: readonly CuratedDomain[]): boolean {
  return exclusions.some((exclusion) =>
    exclusion.exact ? domain === exclusion.domain : isEqualOrUnder(domain, exclusion.domain),
  )
}

function coveredMask(domain: string, records: ReadonlyMap<string, DomainRecord>): number {
  return hostSuffixes(domain)
    .slice(1)
    .reduce((mask, ancestor) => {
      const record = records.get(ancestor)
      return record && !record.exact ? (mask | record.mask) >>> 0 : mask
    }, 0)
}

export function mergeCategoryData(input: MergeInput): MergeResult {
  const collected = collectDomains(input)
  const exclusionHashes = new Set(input.exclusions.map((exclusion) => domainHash(exclusion.domain)))
  const afterExclusions = new Map([...collected].filter(([domain]) => !isExcluded(domain, input.exclusions)))
  const afterSafetyNet = new Map([...afterExclusions].filter(([domain]) => !input.safetyNet.covers(domain)))
  const deduped = new Map<string, DomainRecord>()
  for (const [domain, record] of afterSafetyNet) {
    const mask = (record.mask & ~coveredMask(domain, afterSafetyNet)) >>> 0
    if (mask !== 0) deduped.set(domain, { mask, exact: record.exact })
  }
  const byHash = new Map<bigint, DomainRecord>()
  let hashCollisions = 0
  for (const [domain, record] of deduped) {
    const hash = domainHash(domain)
    const existing = byHash.get(hash)
    if (existing) hashCollisions += 1
    byHash.set(hash, combine(existing, record.mask, record.exact))
  }
  let hashedAdded = 0
  for (const [category, adds] of input.hashedAdds) {
    const bit = bitOf(input.categoryIds, category)
    for (const add of adds) {
      if (exclusionHashes.has(add.hash)) continue
      byHash.set(add.hash, combine(byHash.get(add.hash), bit, add.exact))
      hashedAdded += 1
    }
  }
  let hashedRemoved = 0
  for (const [category, removes] of input.hashedRemoves) {
    const bit = bitOf(input.categoryIds, category)
    for (const remove of removes) {
      const existing = byHash.get(remove.hash)
      if (!existing || (existing.mask & bit) === 0) continue
      hashedRemoved += 1
      const mask = (existing.mask & ~bit) >>> 0
      if (mask === 0) byHash.delete(remove.hash)
      else byHash.set(remove.hash, { mask, exact: existing.exact })
    }
  }
  const entries = [...byHash]
    .map(([hash, record]) => ({ hash, categories: record.mask, exact: record.exact }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
  return {
    entries,
    plaintextDomains: deduped,
    stats: {
      uniqueDomains: collected.size,
      excluded: collected.size - afterExclusions.size,
      safetyNetRemoved: afterExclusions.size - afterSafetyNet.size,
      suffixDeduped: afterSafetyNet.size - deduped.size,
      hashCollisions,
      hashedAdded,
      hashedRemoved,
    },
  }
}
