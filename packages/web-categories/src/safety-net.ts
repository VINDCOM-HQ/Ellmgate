import { hostSuffixes, lenientLookupHost, normaliseEntryDomain } from "./host"

export interface SafetyNet {
  readonly domains: ReadonlySet<string>
  covers(host: string): boolean
}

export function parseListLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

export function parseSafetyNet(text: string): SafetyNet {
  const domains = new Set<string>()
  for (const line of parseListLines(text)) {
    const domain = normaliseEntryDomain(line)
    if (domain === null) throw new Error(`Invalid safety net domain: ${line}`)
    domains.add(domain)
  }
  return createSafetyNet(domains)
}

export function createSafetyNet(domains: ReadonlySet<string>): SafetyNet {
  const frozen: ReadonlySet<string> = new Set(domains)
  return Object.freeze({
    domains: frozen,
    covers(host: string): boolean {
      const normalised = lenientLookupHost(host)
      if (normalised === null) return false
      return hostSuffixes(normalised).some((suffix) => frozen.has(suffix))
    },
  })
}

export const EMPTY_SAFETY_NET: SafetyNet = createSafetyNet(new Set())
