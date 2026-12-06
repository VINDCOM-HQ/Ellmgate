import { z } from "zod"
import { CATEGORY_IDS, CategoryId } from "../categories"
import { hexToHash, isHashHex } from "../hash"
import { normaliseEntryDomain, toAsciiHostname } from "../host"
import type { PublicSuffixList } from "../psl"
import { parseListLines } from "../safety-net"

export const EXACT_KEYWORD = "exact"

export interface CuratedDomain {
  readonly domain: string
  readonly exact: boolean
}

export interface HashedEntry {
  readonly hash: bigint
  readonly exact: boolean
}

export const TldRule = z
  .object({
    tld: z.string().regex(/^[a-z]{2,63}$/),
    category: CategoryId,
    registry: z.string().min(1),
    use: z.string().min(1),
  })
  .strict()
export type TldRule = z.infer<typeof TldRule>

export const TldRules = z
  .object({ rules: z.array(TldRule) })
  .strict()
  .refine((value) => new Set(value.rules.map((rule) => rule.tld)).size === value.rules.length, "duplicate TLD")

export class CurationError extends Error {
  constructor(file: string, line: string, reason: string) {
    super(`${file}: ${reason}: ${line}`)
    this.name = "CurationError"
  }
}

function splitExact(file: string, line: string): { value: string; exact: boolean } {
  const fields = line.split(/\s+/)
  const [value, keyword, ...rest] = fields
  if (!value || rest.length > 0 || (keyword !== undefined && keyword !== EXACT_KEYWORD)) {
    throw new CurationError(file, line, `expected "<value>" or "<value> ${EXACT_KEYWORD}"`)
  }
  return { value, exact: keyword === EXACT_KEYWORD }
}

export function parseCuratedDomains(file: string, text: string, psl: PublicSuffixList): CuratedDomain[] {
  const seen = new Set<string>()
  return parseListLines(text).map((line) => {
    const { value, exact } = splitExact(file, line)
    const domain = normaliseEntryDomain(value)
    if (domain === null) throw new CurationError(file, line, "not a valid domain")
    if (domain !== value) throw new CurationError(file, line, `write the normalised form ${domain}`)
    if (psl.isPublicSuffix(domain)) throw new CurationError(file, line, "is a public suffix")
    if (psl.isPrivateSectionParent(domain)) throw new CurationError(file, line, "is a PSL private-section parent")
    if (seen.has(domain)) throw new CurationError(file, line, "duplicate")
    seen.add(domain)
    return { domain, exact }
  })
}

export function parseExclusions(file: string, text: string): CuratedDomain[] {
  return parseListLines(text).map((line) => {
    const { value, exact } = splitExact(file, line)
    const domain = normaliseEntryDomain(value)
    if (domain === null || domain !== value) throw new CurationError(file, line, "not a normalised domain")
    return { domain, exact }
  })
}

export function parseHashedEntries(file: string, text: string): HashedEntry[] {
  const seen = new Set<string>()
  return parseListLines(text).map((line) => {
    const { value, exact } = splitExact(file, line)
    if (!isHashHex(value)) throw new CurationError(file, line, "not a 16 character lower-case hex hash")
    if (seen.has(value)) throw new CurationError(file, line, "duplicate")
    seen.add(value)
    return { hash: hexToHash(value), exact }
  })
}

export function parseTldRules(text: string, psl: PublicSuffixList): TldRule[] {
  const parsed = TldRules.parse(JSON.parse(text))
  parsed.rules.forEach((rule) => {
    if (toAsciiHostname(rule.tld) !== rule.tld || !psl.isPublicSuffix(rule.tld) || rule.tld.includes(".")) {
      throw new CurationError("tld-rules.json", rule.tld, "is not a top-level domain in the Public Suffix List")
    }
  })
  return parsed.rules
}

export function hashedFileName(category: CategoryId, kind: "add" | "remove"): string {
  return `${category}.${kind}.txt`
}

export const HASHED_CATEGORIES: readonly CategoryId[] = CATEGORY_IDS
