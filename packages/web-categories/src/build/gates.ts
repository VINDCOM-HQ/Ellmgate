import { domainHash } from "../hash"
import type { PackManifest } from "../manifest"
import type { PackEntry } from "../pack"
import type { PublicSuffixList } from "../psl"
import type { SafetyNet } from "../safety-net"
import type { DomainRecord } from "./merge"

export const CHURN_LIMIT = 0.15

export interface GateFailure {
  readonly gate: "safety-net" | "public-suffix" | "churn" | "empty-category"
  readonly message: string
}

export function safetyNetGate(
  entries: readonly PackEntry[],
  plaintextDomains: ReadonlyMap<string, DomainRecord>,
  safetyNet: SafetyNet,
): GateFailure[] {
  const plaintextFailures = [...plaintextDomains.keys()]
    .filter((domain) => safetyNet.covers(domain))
    .map((domain) => ({ gate: "safety-net" as const, message: `${domain} is equal to or under a safety net domain` }))
  const entryHashes = new Set(entries.map((entry) => entry.hash))
  const hashedFailures = [...safetyNet.domains]
    .filter((domain) => entryHashes.has(domainHash(domain)))
    .map((domain) => ({ gate: "safety-net" as const, message: `the pack contains the safety net domain ${domain}` }))
  return [...plaintextFailures, ...hashedFailures]
}

export function publicSuffixGate(
  entries: readonly PackEntry[],
  psl: PublicSuffixList,
  allowedTlds: ReadonlySet<string>,
): GateFailure[] {
  const entryHashes = new Set(entries.map((entry) => entry.hash))
  const parents = [...psl.privateSectionParents]
    .filter((domain) => entryHashes.has(domainHash(domain)))
    .map((domain) => ({
      gate: "public-suffix" as const,
      message: `the pack contains the PSL private-section parent ${domain}`,
    }))
  const suffixes = [...psl.publicSuffixes]
    .filter((suffix) => !allowedTlds.has(suffix) && entryHashes.has(domainHash(suffix)))
    .map((suffix) => ({ gate: "public-suffix" as const, message: `the pack contains the public suffix ${suffix}` }))
  return [...parents, ...suffixes]
}

export interface ChurnReport {
  readonly id: string
  readonly previous: number
  readonly next: number
  readonly churn: number
}

export function churnOf(previous: number, next: number): number {
  if (previous === 0) return next === 0 ? 0 : 1
  return Math.abs(next - previous) / previous
}

export function churnReports(
  previous: PackManifest | null,
  counts: ReadonlyMap<string, number>,
  total: number,
): ChurnReport[] {
  if (previous === null) return []
  const categoryReports = [...counts].map(([id, next]) => {
    const before = previous.categories.find((category) => category.id === id)?.count ?? 0
    return { id, previous: before, next, churn: churnOf(before, next) }
  })
  return [
    { id: "total", previous: previous.entryCount, next: total, churn: churnOf(previous.entryCount, total) },
    ...categoryReports,
  ]
}

export function churnGate(
  previous: PackManifest | null,
  reports: readonly ChurnReport[],
  allowChurn: boolean,
): GateFailure[] {
  if (allowChurn) return []
  if (previous === null) {
    return [
      { gate: "churn", message: "no committed manifest to compare against; pass --allow-churn for the first build" },
    ]
  }
  return reports
    .filter((report) => report.churn > CHURN_LIMIT)
    .map((report) => ({
      gate: "churn" as const,
      message: `${report.id} changed by ${(report.churn * 100).toFixed(1)}% (${report.previous} -> ${report.next}); review and pass --allow-churn`,
    }))
}

export function emptyCategoryGate(counts: ReadonlyMap<string, number>): GateFailure[] {
  return [...counts]
    .filter(([, count]) => count === 0)
    .map(([id]) => ({ gate: "empty-category" as const, message: `category ${id} has no entries` }))
}
