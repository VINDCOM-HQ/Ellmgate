import { hostSuffixes, isValidAsciiHostname, toAsciiHostname } from "./host"

const PRIVATE_SECTION_START = "===BEGIN PRIVATE DOMAINS==="
const WILDCARD = "*."
const EXCEPTION = "!"

export interface PublicSuffixList {
  isPublicSuffix(domain: string): boolean
  isPrivateSectionParent(domain: string): boolean
  readonly privateSectionParents: ReadonlySet<string>
  readonly publicSuffixes: ReadonlySet<string>
}

interface ParsedRules {
  readonly rules: Set<string>
  readonly wildcards: Set<string>
  readonly exceptions: Set<string>
  readonly privateParents: Set<string>
}

function ruleToAscii(rule: string): string | null {
  const ascii = toAsciiHostname(rule)
  return ascii !== null && isValidAsciiHostname(ascii) ? ascii : null
}

function parseRules(text: string): ParsedRules {
  const parsed: ParsedRules = {
    rules: new Set(),
    wildcards: new Set(),
    exceptions: new Set(),
    privateParents: new Set(),
  }
  const lines = text.split(/\r?\n/)
  const privateStart = lines.findIndex((line) => line.includes(PRIVATE_SECTION_START))
  lines.forEach((line, index) => {
    const token = line.trim().split(/\s/)[0] ?? ""
    if (token.length === 0 || token.startsWith("//")) return
    const isPrivate = privateStart >= 0 && index > privateStart
    const isException = token.startsWith(EXCEPTION)
    const isWildcard = token.startsWith(WILDCARD)
    const body = isException ? token.slice(EXCEPTION.length) : isWildcard ? token.slice(WILDCARD.length) : token
    const ascii = ruleToAscii(body)
    if (ascii === null) return
    if (isException) parsed.exceptions.add(ascii)
    else if (isWildcard) parsed.wildcards.add(ascii)
    else parsed.rules.add(ascii)
    if (isPrivate && !isException) {
      hostSuffixes(ascii)
        .filter((suffix) => suffix.includes("."))
        .forEach((suffix) => parsed.privateParents.add(suffix))
    }
  })
  return parsed
}

export function parsePublicSuffixList(text: string): PublicSuffixList {
  const { rules, wildcards, exceptions, privateParents } = parseRules(text)
  const isPublicSuffix = (domain: string): boolean => {
    if (exceptions.has(domain)) return false
    if (rules.has(domain)) return true
    const dot = domain.indexOf(".")
    return dot > 0 && wildcards.has(domain.slice(dot + 1))
  }
  const frozenParents: ReadonlySet<string> = new Set(privateParents)
  const frozenSuffixes: ReadonlySet<string> = new Set([...rules, ...wildcards])
  return Object.freeze({
    isPublicSuffix,
    isPrivateSectionParent: (domain: string) => frozenParents.has(domain),
    privateSectionParents: frozenParents,
    publicSuffixes: frozenSuffixes,
  })
}
