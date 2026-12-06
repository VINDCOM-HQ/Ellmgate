import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"

export namespace EnrollmentTarget {
  export type Target =
    | { readonly kind: "link"; readonly link: string }
    | { readonly kind: "token"; readonly consoleUrl: string; readonly token: string }

  export type Warning = "idn" | "mixed_script" | "insecure"

  export type Preview = {
    readonly consoleUrl: string
    readonly host: string
    readonly warnings: readonly Warning[]
    readonly target: Target
  }

  export type Failure = "invalid_link" | "invalid_console" | "invalid_token"

  export type Result =
    | { readonly ok: true; readonly preview: Preview }
    | { readonly ok: false; readonly error: Failure }

  const LINK_PREFIX = `${EnrollmentProtocol.LINK_SCHEME}?${EnrollmentProtocol.LINK_CONSOLE_PARAM}=`
  const TOKEN_FRAGMENT = `${EnrollmentProtocol.LINK_TOKEN_PARAM}=`
  const FORBIDDEN_IN_ENCODED_CONSOLE = /[&=#?+]/
  const FINGERPRINT = /^[0-9a-f]{32}$/
  const PUNYCODE_PREFIX = "xn--"
  const SCRIPTS = [
    "Latin",
    "Cyrillic",
    "Greek",
    "Armenian",
    "Georgian",
    "Hebrew",
    "Arabic",
    "Devanagari",
    "Thai",
    "Han",
    "Hiragana",
    "Katakana",
    "Hangul",
    "Bopomofo",
    "Cherokee",
  ] as const
  const SCRIPT_PATTERNS = SCRIPTS.map((name) => ({ name, pattern: new RegExp(`\\p{Script=${name}}`, "u") }))
  const LETTER = /\p{L}/u
  const COMPATIBLE_SCRIPT_SETS: readonly ReadonlySet<string>[] = [
    new Set(["Latin", "Han", "Hiragana", "Katakana"]),
    new Set(["Latin", "Han", "Bopomofo"]),
    new Set(["Latin", "Han", "Hangul"]),
  ]

  const failure = (error: Failure): Result => ({ ok: false, error })

  export function isEnrollmentLink(value: string): boolean {
    return value.startsWith(`${EnrollmentProtocol.LINK_SCHEME}?`)
  }

  function decodeComponent(value: string): string | null {
    try {
      return decodeURIComponent(value)
    } catch {
      return null
    }
  }

  export function fromLink(link: string): Result {
    if (!link.startsWith(LINK_PREFIX)) return failure("invalid_link")
    const rest = link.slice(LINK_PREFIX.length)
    const hash = rest.indexOf("#")
    if (hash < 0) return failure("invalid_link")
    const encoded = rest.slice(0, hash)
    const fragment = rest.slice(hash + 1)
    if (FORBIDDEN_IN_ENCODED_CONSOLE.test(encoded)) return failure("invalid_link")
    if (!fragment.startsWith(TOKEN_FRAGMENT)) return failure("invalid_link")
    if (!EnrollmentProtocol.parseToken(fragment.slice(TOKEN_FRAGMENT.length))) return failure("invalid_link")
    const rawConsole = decodeComponent(encoded)
    if (rawConsole === null) return failure("invalid_link")
    const canonical = ConsoleUrl.canonicalise(rawConsole)
    if (!canonical.ok) return failure("invalid_link")
    return { ok: true, preview: preview(rawConsole, canonical.url, { kind: "link", link }) }
  }

  export function fromConsole(consoleUrl: string, token: string): Result {
    const canonical = ConsoleUrl.canonicalise(consoleUrl)
    if (!canonical.ok) return failure("invalid_console")
    const trimmedToken = token.trim()
    if (!EnrollmentProtocol.parseToken(trimmedToken)) return failure("invalid_token")
    return {
      ok: true,
      preview: preview(consoleUrl, canonical.url, { kind: "token", consoleUrl: canonical.url, token: trimmedToken }),
    }
  }

  function preview(rawConsole: string, canonical: string, target: Target): Preview {
    const host = new URL(canonical).host
    return { consoleUrl: canonical, host, warnings: warningsFor(rawConsole, canonical, host), target }
  }

  function rawHostname(rawConsole: string): string {
    const afterScheme = rawConsole.trim().replace(/^[A-Za-z][A-Za-z0-9+.-]*:[/\\]*/, "")
    const authority = afterScheme.split(/[/\\?#]/)[0] ?? ""
    const withoutUserinfo = authority.slice(authority.lastIndexOf("@") + 1)
    return withoutUserinfo.startsWith("[") ? "" : withoutUserinfo.replace(/:[0-9]*$/, "")
  }

  function hostnameOf(host: string): string {
    return host.startsWith("[") ? "" : host.replace(/:[0-9]+$/, "")
  }

  function unicodeLabels(hostname: string): string[] {
    return hostname
      .split(".")
      .map((label) =>
        label.toLowerCase().startsWith(PUNYCODE_PREFIX)
          ? (decodePunycodeLabel(label.slice(PUNYCODE_PREFIX.length)) ?? label)
          : label,
      )
  }

  function hasIdn(rawHost: string, hostname: string): boolean {
    return [...rawHost].some((char) => char.codePointAt(0)! > 0x7f) || hostname.split(".").some(isPunycodeLabel)
  }

  function isPunycodeLabel(label: string): boolean {
    return label.toLowerCase().startsWith(PUNYCODE_PREFIX)
  }

  function scriptOf(char: string): string {
    return SCRIPT_PATTERNS.find((entry) => entry.pattern.test(char))?.name ?? `other:${char}`
  }

  export function scriptsOf(text: string): ReadonlySet<string> {
    return new Set([...text].filter((char) => LETTER.test(char)).map(scriptOf))
  }

  export function isMixedScript(text: string): boolean {
    const scripts = scriptsOf(text)
    if (scripts.size <= 1) return false
    return !COMPATIBLE_SCRIPT_SETS.some((allowed) => [...scripts].every((script) => allowed.has(script)))
  }

  function warningsFor(rawConsole: string, canonical: string, host: string): Warning[] {
    const hostname = hostnameOf(host)
    const rawHost = rawHostname(rawConsole)
    const labels = [...unicodeLabels(rawHost), ...unicodeLabels(hostname)]
    return [
      ...(hasIdn(rawHost, hostname) ? (["idn"] as const) : []),
      ...(labels.some(isMixedScript) ? (["mixed_script"] as const) : []),
      ...(canonical.startsWith("https://") ? [] : (["insecure"] as const)),
    ]
  }

  export function formatFingerprint(fingerprint: string): string | null {
    if (!FINGERPRINT.test(fingerprint)) return null
    return fingerprint.match(/.{4}/g)?.join(" ") ?? null
  }

  const BASE = 36
  const T_MIN = 1
  const T_MAX = 26
  const SKEW = 38
  const DAMP = 700
  const INITIAL_BIAS = 72
  const INITIAL_N = 128
  const MAX_CODE_POINT = 0x10ffff

  function adapt(delta: number, points: number, first: boolean): number {
    const scaled = first ? Math.floor(delta / DAMP) : Math.floor(delta / 2)
    const grown = scaled + Math.floor(scaled / points)
    const step = (value: number, k: number): number =>
      value > ((BASE - T_MIN) * T_MAX) / 2
        ? step(Math.floor(value / (BASE - T_MIN)), k + BASE)
        : k + Math.floor(((BASE - T_MIN + 1) * value) / (value + SKEW))
    return step(grown, 0)
  }

  function digitOf(char: string): number | null {
    const code = char.charCodeAt(0)
    if (code >= 0x30 && code <= 0x39) return code - 22
    if (code >= 0x41 && code <= 0x5a) return code - 0x41
    if (code >= 0x61 && code <= 0x7a) return code - 0x61
    return null
  }

  export function decodePunycodeLabel(encoded: string): string | null {
    const delimiter = encoded.lastIndexOf("-")
    const basic = delimiter > 0 ? encoded.slice(0, delimiter) : ""
    if ([...basic].some((char) => char.charCodeAt(0) > 0x7f)) return null
    const output = [...basic].map((char) => char.codePointAt(0)!)
    const digits = [...(delimiter > 0 ? encoded.slice(delimiter + 1) : encoded)]
    let n = INITIAL_N
    let bias = INITIAL_BIAS
    let i = 0
    let index = 0
    while (index < digits.length) {
      const oldI = i
      let w = 1
      for (let k = BASE; ; k += BASE) {
        const char = digits[index++]
        if (char === undefined) return null
        const digit = digitOf(char)
        if (digit === null) return null
        i += digit * w
        if (!Number.isSafeInteger(i)) return null
        const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias
        if (digit < t) break
        w *= BASE - t
        if (!Number.isSafeInteger(w)) return null
      }
      const points = output.length + 1
      bias = adapt(i - oldI, points, oldI === 0)
      n += Math.floor(i / points)
      if (n > MAX_CODE_POINT) return null
      i %= points
      output.splice(i, 0, n)
      i += 1
    }
    return String.fromCodePoint(...output)
  }
}
