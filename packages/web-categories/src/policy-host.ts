const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//
const WILDCARD_PREFIX = "*."
const WWW_PREFIX = "www."
const UNPARSEABLE_HOST_TEXT = /[\s@/?#\\]/

export interface DomainPattern {
  readonly wildcard: boolean
  readonly base: string
}

function stripTrailingDots(value: string): string {
  return value.replace(/\.+$/, "")
}

function unbracket(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value
}

export function toAsciiHost(host: string): string {
  const lowered = stripTrailingDots(unbracket(host.trim().toLowerCase()))
  if (lowered === "" || UNPARSEABLE_HOST_TEXT.test(lowered)) return lowered
  const candidate = lowered.includes(":") ? `[${lowered}]` : lowered
  try {
    return stripTrailingDots(unbracket(new URL(`http://${candidate}/`).hostname)) || lowered
  } catch {
    return lowered
  }
}

export function parseDomainPattern(raw: string): DomainPattern {
  const withoutScheme = raw.trim().toLowerCase().replace(SCHEME_PREFIX, "")
  const hostPart = withoutScheme.split(/[/?#]/, 1)[0] ?? ""
  const wildcard = hostPart.startsWith(WILDCARD_PREFIX)
  const base = toAsciiHost(wildcard ? hostPart.slice(WILDCARD_PREFIX.length) : hostPart)
  return { wildcard, base }
}

export function normaliseDomainPattern(domain: string): string {
  const pattern = parseDomainPattern(domain)
  if (pattern.base === "") return ""
  return pattern.wildcard ? `${WILDCARD_PREFIX}${pattern.base}` : pattern.base
}

export function normaliseDomainPatterns(domains: readonly string[]): string[] {
  return [...new Set(domains.map(normaliseDomainPattern).filter((domain) => domain !== ""))]
}

export function urlHostname(url: string): string | null {
  try {
    const hostname = toAsciiHost(new URL(url).hostname)
    return hostname === "" ? null : hostname
  } catch {
    return null
  }
}

function withoutWww(host: string): string {
  return host.startsWith(WWW_PREFIX) && host.length > WWW_PREFIX.length ? host.slice(WWW_PREFIX.length) : host
}

export function hostMatches(hostname: string, pattern: string): boolean {
  const host = toAsciiHost(hostname)
  const { wildcard, base } = parseDomainPattern(pattern)
  if (host === "" || base === "") return false
  const isSubdomain = host.endsWith(`.${base}`)
  if (wildcard) return isSubdomain
  return withoutWww(host) === withoutWww(base) || isSubdomain
}
