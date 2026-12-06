import { normaliseEntryDomain } from "../host"
import type { PublicSuffixList } from "../psl"
import type { SourceFormat } from "./lock"

export interface ParsedDomain {
  readonly domain: string
  readonly exact: boolean
}

export interface ParseStats {
  readonly lines: number
  readonly accepted: number
  readonly invalid: number
  readonly publicSuffix: number
  readonly privateSectionParent: number
  readonly nonBlockingAddress: number
}

export interface ParseResult {
  readonly domains: readonly ParsedDomain[]
  readonly stats: ParseStats
}

const HOSTS_ADDRESSES = new Set(["0.0.0.0", "127.0.0.1", "::", "::1"])
const LOCAL_NAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "local",
  "broadcasthost",
  "ip6-localhost",
  "ip6-loopback",
])
const MAX_LINE_LENGTH = 2048

type LineOutcome =
  | { kind: "skip" }
  | { kind: "candidate"; value: string }
  | { kind: "nonBlocking" }
  | { kind: "invalid" }

function stripComment(line: string): string {
  const hash = line.indexOf("#")
  return (hash >= 0 ? line.slice(0, hash) : line).trim()
}

function classifyLine(rawLine: string, format: SourceFormat): LineOutcome {
  if (rawLine.length > MAX_LINE_LENGTH) return { kind: "invalid" }
  const line = stripComment(rawLine)
  if (line.length === 0) return { kind: "skip" }
  const fields = line.split(/\s+/)
  if (format === "domains") {
    return fields.length === 1 && fields[0] ? { kind: "candidate", value: fields[0] } : { kind: "invalid" }
  }
  const [address, ...names] = fields
  if (!address || names.length !== 1 || !names[0]) return { kind: "invalid" }
  if (!HOSTS_ADDRESSES.has(address)) return { kind: "nonBlocking" }
  if (LOCAL_NAMES.has(names[0].toLowerCase())) return { kind: "skip" }
  return { kind: "candidate", value: names[0] }
}

export function parseSourceText(text: string, format: SourceFormat, psl: PublicSuffixList): ParseResult {
  const domains: ParsedDomain[] = []
  const counters = { lines: 0, invalid: 0, publicSuffix: 0, privateSectionParent: 0, nonBlockingAddress: 0 }
  const exact = format === "hosts"
  for (const rawLine of text.split(/\r?\n/)) {
    counters.lines += 1
    const outcome = classifyLine(rawLine, format)
    if (outcome.kind === "skip") continue
    if (outcome.kind === "invalid") {
      counters.invalid += 1
      continue
    }
    if (outcome.kind === "nonBlocking") {
      counters.nonBlockingAddress += 1
      continue
    }
    const domain = normaliseEntryDomain(outcome.value)
    if (domain === null) {
      counters.invalid += 1
      continue
    }
    if (psl.isPublicSuffix(domain)) {
      counters.publicSuffix += 1
      continue
    }
    if (psl.isPrivateSectionParent(domain)) {
      counters.privateSectionParent += 1
      continue
    }
    domains.push({ domain, exact })
  }
  return { domains, stats: { ...counters, accepted: domains.length } }
}
