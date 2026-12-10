import { Policy } from "./policy"

export namespace PolicyUrlRule {
  export type CanonicalUrl = {
    readonly scheme: string
    readonly host: string
    readonly port: number | undefined
    readonly effectivePort: number | undefined
    readonly pathAndQuery: string
  }

  type UrlPattern = {
    readonly scheme: string | undefined
    readonly host: string
    readonly port: string | undefined
    readonly path: string
  }

  type Reach = "exact" | "wide"

  const SCHEME_SEPARATOR = "://"
  const WEB_SCHEMES: readonly string[] = ["http", "https"]
  const ROOT_PATH = "/"
  const HOST_BARRIERS: readonly string[] = ["/", "?", "#", "@", ":"]
  const NO_BARRIERS: readonly string[] = []
  const STAR = "*"
  const ANY_ONE = "?"
  const SCHEME_GLOB = /^[A-Za-z0-9+.*?-]+$/
  const PORT_GLOB = /^[0-9*?]*$/
  const WILDCARD = /[*?]/
  const ASCII = /^[\x00-\x7f]*$/
  const LABEL_PROBE_SUFFIX = ".invalid"
  const OPTIONAL_ARGUMENTS_SUFFIX = " *"
  const DECODE_ROUNDS = 4
  const ESCAPE = 0x25
  const KNOWN_DEFAULT_PORTS: Readonly<Record<string, number>> = { http: 80, https: 443, ws: 80, wss: 443, ftp: 21 }

  function normalised(text: string): string {
    return text.trim().replaceAll("\\", "/")
  }

  function parsedUrl(raw: string): URL | undefined {
    try {
      return new URL(raw)
    } catch {
      return undefined
    }
  }

  function trimTrailingDots(text: string): string {
    return text.replace(/\.+$/, "")
  }

  export function parse(raw: string): CanonicalUrl | undefined {
    const url = parsedUrl(raw.trim())
    if (url === undefined) return undefined
    const host = trimTrailingDots(url.hostname).toLowerCase()
    if (host.length === 0) return undefined
    const scheme = url.protocol.slice(0, -1).toLowerCase()
    const port = url.port === "" ? undefined : Number(url.port)
    return {
      scheme,
      host,
      port,
      effectivePort: port ?? KNOWN_DEFAULT_PORTS[scheme],
      pathAndQuery: `${url.pathname}${url.search}`,
    }
  }

  export function text(url: CanonicalUrl): string {
    const port = url.port === undefined ? "" : `:${url.port}`
    return `${url.scheme}${SCHEME_SEPARATOR}${url.host}${port}${url.pathAndQuery}`
  }

  export function canonical(raw: string): string | undefined {
    const url = parse(raw)
    return url === undefined ? undefined : text(url)
  }

  function patternVariants(pattern: string): string[] {
    const normal = normalised(pattern)
    return normal.endsWith(OPTIONAL_ARGUMENTS_SUFFIX)
      ? [normal, normal.slice(0, -OPTIONAL_ARGUMENTS_SUFFIX.length)]
      : [normal]
  }

  function coversEveryUrl(pattern: string): boolean {
    return patternVariants(pattern).some((variant) => variant.length > 0 && [...variant].every((symbol) => symbol === STAR))
  }

  function globStep(text: readonly string[], reach: readonly boolean[], symbol: string, barriers: readonly string[]): boolean[] {
    const open = (index: number) => index > 0 && !barriers.includes(text[index - 1] ?? "")
    if (symbol === STAR) {
      const next: boolean[] = []
      for (const [index, reached] of reach.entries()) {
        next.push(reached || (index > 0 && next[index - 1] === true && open(index)))
      }
      return next
    }
    if (symbol === ANY_ONE) return reach.map((_, index) => open(index) && reach[index - 1] === true)
    return reach.map((_, index) => index > 0 && reach[index - 1] === true && text[index - 1] === symbol)
  }

  function glob(value: string, pattern: string, barriers: readonly string[]): boolean {
    const symbols = [...value]
    const start = Array.from({ length: symbols.length + 1 }, (_, index) => index === 0)
    const reach = [...pattern].reduce((current, symbol) => globStep(symbols, current, symbol, barriers), start)
    return reach.at(-1) === true
  }

  function textGlob(value: string, pattern: string): boolean {
    return patternVariants(pattern).some((variant) => glob(value, variant, NO_BARRIERS))
  }

  function splitScheme(pattern: string): { readonly scheme: string | undefined; readonly rest: string } {
    const index = pattern.indexOf(SCHEME_SEPARATOR)
    if (index < 0) return { scheme: undefined, rest: pattern }
    const candidate = pattern.slice(0, index)
    if (!SCHEME_GLOB.test(candidate)) return { scheme: undefined, rest: pattern }
    return { scheme: candidate.toLowerCase(), rest: pattern.slice(index + SCHEME_SEPARATOR.length) }
  }

  function splitPort(authority: string): { readonly host: string; readonly port: string | undefined } | undefined {
    if (authority.startsWith("[")) {
      const close = authority.indexOf("]")
      if (close < 0) return undefined
      const host = authority.slice(0, close + 1)
      const rest = authority.slice(close + 1)
      if (rest.length === 0) return { host, port: undefined }
      return rest.startsWith(":") ? { host, port: rest.slice(1) } : undefined
    }
    const index = authority.indexOf(":")
    if (index < 0) return { host: authority, port: undefined }
    const port = authority.slice(index + 1)
    return port.includes(":") ? undefined : { host: authority.slice(0, index), port }
  }

  function portGlob(port: string | undefined): { readonly port: string | undefined } | undefined {
    if (port === undefined || port.length === 0) return { port: undefined }
    if (!PORT_GLOB.test(port)) return undefined
    const trimmed = port.replace(/^0+/, "")
    return { port: WILDCARD.test(port) || trimmed.length === 0 ? port : trimmed }
  }

  function canonicalLabel(label: string): string | undefined {
    if (ASCII.test(label)) return label.toLowerCase()
    if (WILDCARD.test(label)) return undefined
    const probe = parsedUrl(`http://${label}${LABEL_PROBE_SUFFIX}/`)
    if (probe === undefined || !probe.hostname.endsWith(LABEL_PROBE_SUFFIX)) return undefined
    return probe.hostname.slice(0, -LABEL_PROBE_SUFFIX.length)
  }

  function canonicalHostGlob(host: string): string | undefined {
    if (host.length === 0) return undefined
    if (!WILDCARD.test(host)) {
      const probe = parsedUrl(`http://${host}/`)
      if (probe === undefined) return undefined
      const canonicalHost = trimTrailingDots(probe.hostname).toLowerCase()
      return canonicalHost.length > 0 ? canonicalHost : undefined
    }
    const labels = trimTrailingDots(host).split(".").map(canonicalLabel)
    return labels.every((label): label is string => label !== undefined) ? labels.join(".") : undefined
  }

  function parsePattern(pattern: string): UrlPattern | undefined {
    const { scheme, rest } = splitScheme(normalised(pattern))
    const withoutFragment = rest.split("#")[0] ?? ""
    const slash = withoutFragment.indexOf("/")
    const authority = slash < 0 ? withoutFragment : withoutFragment.slice(0, slash)
    const path = slash < 0 ? "" : withoutFragment.slice(slash)
    if (authority.includes("@")) return undefined
    const split = splitPort(authority)
    if (split === undefined) return undefined
    const host = canonicalHostGlob(split.host)
    const port = portGlob(split.port)
    if (host === undefined || port === undefined) return undefined
    return { scheme, host, port: port.port, path: path.length === 0 ? ROOT_PATH : path }
  }

  function schemeMatches(url: CanonicalUrl, scheme: string | undefined, reach: Reach): boolean {
    const web = WEB_SCHEMES.includes(url.scheme)
    if (scheme === undefined) return web
    if (reach === "wide" && WEB_SCHEMES.includes(scheme)) return web
    return glob(url.scheme, scheme, NO_BARRIERS)
  }

  function portMatches(url: CanonicalUrl, port: string | undefined, reach: Reach): boolean {
    if (port === undefined) return reach === "wide" || url.port === undefined
    return url.effectivePort !== undefined && glob(String(url.effectivePort), port, NO_BARRIERS)
  }

  function hexValue(byte: number | undefined): number | undefined {
    if (byte === undefined) return undefined
    const digit = Number.parseInt(String.fromCharCode(byte), 16)
    return Number.isNaN(digit) ? undefined : digit
  }

  function percentDecodedOnce(value: string): string {
    const bytes = new TextEncoder().encode(value)
    const decoded: number[] = []
    let index = 0
    while (index < bytes.length) {
      const high = bytes[index] === ESCAPE ? hexValue(bytes[index + 1]) : undefined
      const low = high === undefined ? undefined : hexValue(bytes[index + 2])
      if (high !== undefined && low !== undefined) {
        decoded.push(high * 16 + low)
        index += 3
      } else {
        decoded.push(bytes[index] ?? 0)
        index += 1
      }
    }
    return new TextDecoder().decode(new Uint8Array(decoded))
  }

  function decoded(value: string): string {
    return Array.from({ length: DECODE_ROUNDS }).reduce<string>((current) => percentDecodedOnce(current), value)
  }

  function pathMatches(url: CanonicalUrl, path: string, reach: Reach): boolean {
    return (
      glob(url.pathAndQuery, path, NO_BARRIERS) ||
      (reach === "wide" && glob(decoded(url.pathAndQuery), path, NO_BARRIERS))
    )
  }

  function structuralMatch(url: CanonicalUrl, pattern: UrlPattern, reach: Reach): boolean {
    return (
      schemeMatches(url, pattern.scheme, reach) &&
      glob(url.host, pattern.host, HOST_BARRIERS) &&
      portMatches(url, pattern.port, reach) &&
      pathMatches(url, pattern.path, reach)
    )
  }

  function denyMatches(url: string, pattern: string): boolean {
    const canonicalUrl = parse(url)
    const parsed = parsePattern(pattern)
    const structural = canonicalUrl !== undefined && parsed !== undefined && structuralMatch(canonicalUrl, parsed, "wide")
    return (
      structural ||
      textGlob(normalised(url), pattern) ||
      (canonicalUrl !== undefined && textGlob(text(canonicalUrl), pattern))
    )
  }

  export function matches(url: string, pattern: string, action: Policy.Action): boolean {
    if (coversEveryUrl(pattern)) return true
    if (Policy.normalised(action) === "deny") return denyMatches(url, pattern)
    const canonicalUrl = parse(url)
    const parsed = parsePattern(pattern)
    return canonicalUrl !== undefined && parsed !== undefined && structuralMatch(canonicalUrl, parsed, "exact")
  }
}
