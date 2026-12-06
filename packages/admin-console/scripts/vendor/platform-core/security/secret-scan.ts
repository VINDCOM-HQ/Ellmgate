import { PanDetect } from "./pan-detect"

export namespace SecretScan {
  export const SCANNER = "ellmgate-secrets"
  export const VERSION = "2.0.0"

  type Accept = (value: string, match: RegExpMatchArray) => boolean
  type Classify = (match: RegExpMatchArray) => string

  type Pattern = {
    readonly types: readonly [string, ...string[]]
    readonly source: string
    readonly flags: string
    readonly group?: number
    readonly accept?: Accept
    readonly classify?: Classify
    readonly split?: (value: string) => readonly (readonly [number, number])[]
  }

  const PLACEHOLDER_WORD =
    /^(?:x+|\*+|changeme|change_me|placeholder|password|passwd|secret|redacted|example|dummy|pass|pwd|pw|postgres|admin|root|guest|test|null|none|undefined|true|false)$/i
  const PLACEHOLDER_MARKER =
    /example|placeholder|replace|change_?me|your[-_ ]|dummy|decoy|fake|synthetic|redacted|not[-_]a[-_]real|secretref:|keyvaultref:|x{4,}|\*{3,}|\.\.\.|…/i
  const TEMPLATE_START = /^(?:\$|\{\{|<|%|\[REDACTED)/

  function isPlaceholder(value: string): boolean {
    const trimmed = value.trim()
    return (
      trimmed.length === 0 ||
      PLACEHOLDER_WORD.test(trimmed) ||
      PLACEHOLDER_MARKER.test(trimmed) ||
      TEMPLATE_START.test(trimmed)
    )
  }

  const MIN_ASSIGNED_LENGTH = 8
  const ENV_IDENTIFIER = /^[A-Z][A-Z0-9_]*$/
  const MEMBER_CHAIN = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/
  const CODE_CHARS = /[()[\]{}<>]|=>|::|\\[nrt]/
  const PATH_START = /^(?:\/|\.{1,2}\/|~|[A-Za-z]:\\)/

  function hasKeyBoundary(match: RegExpMatchArray): boolean {
    const prefix = match[1] ?? ""
    if (/^pass$/i.test(match[2] ?? "") && prefix.length === 0) return false
    return prefix.length === 0 || /[_-]$/.test(prefix) || /^[A-Z]/.test(match[2] ?? "")
  }

  const CODE_WORDS = new Set(
    "null nil none undefined true false string str bool required optional empty hidden masked secret password token".split(
      " ",
    ),
  )

  function isSelfReference(value: string, match: RegExpMatchArray): boolean {
    return value.replace(/!$/, "") === `${match[1] ?? ""}${match[2] ?? ""}`
  }

  function isLooseContext(match: RegExpMatchArray, quoted: boolean): boolean {
    const input = match.input ?? ""
    const index = match.index ?? 0
    if (/[.:]/.test(input.charAt(index - 1))) return false
    const operator = match[3] ?? ""
    if (quoted || /^(?::=|=)$/.test(operator)) return true
    const atLineEnd = /^[ \t]*(?:\r?\n|$)/.test(input.slice(index + match[0].length, index + match[0].length + 3))
    return /^[A-Z0-9_-]+$/.test(`${match[1] ?? ""}${match[2] ?? ""}`) && operator.trim() === ":" && atLineEnd
  }

  function isRelaxedValue(value: string, password: boolean): boolean {
    if (value.length < (password ? 3 : MIN_ASSIGNED_LENGTH) || CODE_WORDS.has(value.toLowerCase())) return false
    return password || !/^\d+$/.test(value)
  }

  function assignedAccept(quoted: boolean): Accept {
    return (value, match) => {
      if (!hasKeyBoundary(match) || isSelfReference(value, match) || /\s/.test(value) || isCodeShaped(value)) {
        return false
      }
      if (isLooseContext(match, quoted)) return isRelaxedValue(value, classifyAssigned(match) === ASSIGNED_TYPES[0])
      return value.length >= MIN_ASSIGNED_LENGTH && /\p{L}/u.test(value) && /[^\p{L}_-]/u.test(value)
    }
  }

  const PRIVATE_KEY_BODY = /-----BEGIN[ A-Z]{0,40}PRIVATE KEY-----([\s\S]*?)(?:-----END|$)/
  const MIN_PRIVATE_KEY_BODY = 16

  function isRealPrivateKeyBlock(block: string): boolean {
    const body = (PRIVATE_KEY_BODY.exec(block)?.[1] ?? "").replace(/^[A-Za-z-]+:[^\n]*$/gm, "").replace(/\s+/g, "")
    return body.length >= MIN_PRIVATE_KEY_BODY && /^[A-Za-z0-9+/=]+$/.test(body) && !isPlaceholder(body)
  }

  const hasRealPassword: Accept = (userinfo) => {
    const separator = userinfo.indexOf(":")
    const user = userinfo.slice(0, separator)
    const password = userinfo.slice(separator + 1)
    return password !== user && !/^\d{1,5}$/.test(password) && !isPlaceholder(password)
  }

  const isBearerValue: Accept = (value) => /[^A-Za-z-]/.test(value)

  function isCodeShaped(value: string): boolean {
    if (/^[&*!@:=.]/.test(value) || ENV_IDENTIFIER.test(value) || MEMBER_CHAIN.test(value)) return true
    return CODE_CHARS.test(value) || PATH_START.test(value)
  }

  const isAuthValue: Accept = (value, match) =>
    value.length >= 6 &&
    !isCodeShaped(value) &&
    (/[^\p{L}_-]/u.test(value) || (match[1] !== undefined && value.length >= 12))

  const isDigestValue: Accept = (value) => /\bresponse[ \t]*=/i.test(value)

  const isCliValue: Accept = (value) => !/^[a-z]{1,6}$/.test(value) && !isCodeShaped(value)

  const isConnectionPassword: Accept = (value, match) => {
    const index = match.index ?? 0
    const input = match.input ?? ""
    return value.trim().length > 0 && (input.charAt(index - 1) === ";" || input.charAt(index + match[0].length) === ";")
  }

  const COOKIE_ATTRIBUTES = new Set(["path", "domain", "expires", "max-age", "samesite", "secure", "httponly"])
  const COOKIE_PAIR = /(?:^|;)[ \t]*([A-Za-z0-9_.!#$%&'*+^|~-]{1,128})=([^;\s"'`]{1,4096})/g

  function cookieValues(header: string): readonly (readonly [number, number])[] {
    return [...header.matchAll(COOKIE_PAIR)].flatMap((pair) => {
      const name = (pair[1] ?? "").toLowerCase()
      const value = pair[2] ?? ""
      if (COOKIE_ATTRIBUTES.has(name) || isPlaceholder(value)) return []
      const start = (pair.index ?? 0) + pair[0].length - value.length
      return [[start, start + value.length] as const]
    })
  }

  const CLI_FLAG = "(?<![\\w-])--(?:password|passwd|token|secret|api[-_]key|client[-_]secret)(?:[ \\t]+|=)"
  const AUTH_KEY = "\\b(?:proxy-)?authorization[\"']?[ \\t]*(?::=|=(?![=>])|:(?!:))[ \\t]*[\"'`]?"

  const CONNECTION_SCHEMES = new Set(["postgres", "postgresql", "mysql", "mongodb", "mongodb+srv", "redis", "amqp"])
  const URL_TYPES = ["connection_string_credentials", "url_credentials"] as const
  const ASSIGNED_TYPES = ["assigned_password", "assigned_secret"] as const

  const classifyUrl: Classify = (match) =>
    CONNECTION_SCHEMES.has((match[1] ?? "").toLowerCase()) ? URL_TYPES[0] : URL_TYPES[1]
  const classifyAssigned: Classify = (match) =>
    /^(?:password|passwd|passphrase|pass|pwd)$/i.test(match[2] ?? "") ? ASSIGNED_TYPES[0] : ASSIGNED_TYPES[1]

  const ASSIGNED_KEYWORD =
    "(password|passwd|passphrase|pass|pwd|secret(?:[_-]?key)?|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)"
  const ASSIGNED_KEY = `(?<![A-Za-z0-9_-])(?<!\\$\\{)([A-Za-z0-9_-]{0,40}?)${ASSIGNED_KEYWORD}(?![A-Za-z0-9_-])["']?`
  const ASSIGN_OPERATOR = "([ \\t]*(?::=|=>|=(?![=>~])|:(?![:=]))[ \\t]*)"
  const PEM_BEGIN = "-----BEGIN[ A-Z]{0,40}PRIVATE KEY-----"
  const ASSIGNED_ACCEPT = { quoted: assignedAccept(true), bare: assignedAccept(false) }

  const PATTERNS: readonly Pattern[] = [
    {
      types: ["private_key"],
      source: `${PEM_BEGIN}(?:[A-Za-z0-9+/=\\s:,.]|-(?!----)){16,16384}?-----END[ A-Z]{0,40}PRIVATE KEY-----`,
      flags: "g",
      accept: isRealPrivateKeyBlock,
    },
    {
      types: ["private_key"],
      source: `${PEM_BEGIN}[A-Za-z0-9+/=\\r\\n]{16,}`,
      flags: "g",
      accept: isRealPrivateKeyBlock,
    },
    { types: ["enrollment_token"], source: "\\begt_[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{16,}", flags: "g" },
    { types: ["integration_key"], source: "\\bigk_[0-9a-f]{32,}", flags: "g" },
    { types: ["anthropic_key"], source: "\\bsk-ant-[A-Za-z0-9_-]{20,}", flags: "g" },
    { types: ["openai_key"], source: "\\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}", flags: "g" },
    { types: ["github_token"], source: "\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\\b", flags: "g" },
    { types: ["github_pat"], source: "\\bgithub_pat_[A-Za-z0-9_]{40,}\\b", flags: "g" },
    { types: ["gitlab_pat"], source: "\\bglpat-[A-Za-z0-9_-]{20,}", flags: "g" },
    { types: ["slack_token"], source: "\\bxox[abeprs]-[A-Za-z0-9-]{10,}", flags: "g" },
    { types: ["aws_access_key"], source: "\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b", flags: "g" },
    { types: ["google_api_key"], source: "\\bAIza[0-9A-Za-z_-]{35}", flags: "g" },
    { types: ["stripe_key"], source: "\\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\\b", flags: "g" },
    { types: ["jwt"], source: "\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}", flags: "g" },
    {
      types: ["bearer_token"],
      source: "\\bBearer[ \\t]+([A-Za-z0-9._~+/-]{20,}=*)",
      flags: "g",
      group: 1,
      accept: isBearerValue,
    },
    {
      types: [...URL_TYPES],
      source: "\\b([A-Za-z][A-Za-z0-9+.-]{0,31})://([^\\s/?#@:]{0,256}:[^\\s/?#]{1,256})@",
      flags: "g",
      group: 2,
      accept: hasRealPassword,
      classify: classifyUrl,
    },
    {
      types: ["auth_header"],
      source: `${AUTH_KEY}digest[ \\t]+([^\\n]{1,1024})`,
      flags: "gi",
      group: 1,
      accept: isDigestValue,
    },
    {
      types: ["auth_header"],
      source: `${AUTH_KEY}(?:([A-Za-z][A-Za-z0-9_-]{0,30})[ \\t]+)?([^\\s"'\`,;)]{1,512})`,
      flags: "gi",
      group: 2,
      accept: isAuthValue,
    },
    {
      types: ["cookie_header"],
      source: "\\b(?:set-)?cookie[\"']?[ \\t]*:[ \\t]*([^\\n]{1,2048})",
      flags: "gi",
      group: 1,
      split: cookieValues,
    },
    {
      types: ["connection_string_password"],
      source: "(?:^|(?<=;))[ \\t]*(?:password|pwd)=(?!=)([^;\\n\"'`]{1,256})",
      flags: "gim",
      group: 1,
      accept: isConnectionPassword,
    },
    {
      types: ["cli_secret_flag"],
      source: `${CLI_FLAG}(?![-"'])(?!(?:or|and|nor)[ \\t]+-)([^\\s"'\`]{1,256})`,
      flags: "gi",
      group: 1,
      accept: isCliValue,
    },
    {
      types: ["cli_secret_flag"],
      source: `${CLI_FLAG}["']([^"'\\n]{1,256})["']`,
      flags: "gi",
      group: 1,
    },
    {
      types: [...ASSIGNED_TYPES],
      source: `${ASSIGNED_KEY}${ASSIGN_OPERATOR}["'\`]([^"'\`\\n]{1,256})["'\`]`,
      flags: "gi",
      group: 4,
      accept: ASSIGNED_ACCEPT.quoted,
      classify: classifyAssigned,
    },
    {
      types: [...ASSIGNED_TYPES],
      source: `${ASSIGNED_KEY}${ASSIGN_OPERATOR}([^\\s"'\`,;&]{1,256})`,
      flags: "gi",
      group: 4,
      accept: ASSIGNED_ACCEPT.bare,
      classify: classifyAssigned,
    },
  ]

  export const TYPES: readonly string[] = [...new Set(PATTERNS.flatMap((pattern) => pattern.types))]

  const COMPILED: readonly { readonly pattern: Pattern; readonly regex: RegExp }[] = PATTERNS.map((pattern) => ({
    pattern,
    regex: new RegExp(pattern.source, pattern.flags),
  }))

  export type Span = { readonly type: string; readonly start: number; readonly end: number }

  export type Result = { readonly text: string; readonly counts: Readonly<Record<string, number>> }

  function spansFor(pattern: Pattern, regex: RegExp, text: string): Span[] {
    const spans: Span[] = []
    for (const match of text.matchAll(regex)) {
      const whole = match[0]
      const index = match.index ?? 0
      const captured = pattern.group === undefined ? whole : match[pattern.group]
      if (!captured || (!pattern.split && isPlaceholder(captured))) continue
      if (pattern.accept && !pattern.accept(captured, match)) continue
      const offset = pattern.group === undefined ? 0 : whole.lastIndexOf(captured)
      const type = pattern.classify ? pattern.classify(match) : pattern.types[0]
      const start = index + offset
      const pieces = pattern.split ? pattern.split(captured) : [[0, captured.length] as const]
      for (const [from, to] of pieces) spans.push({ type, start: start + from, end: start + to })
    }
    return spans
  }

  function mergeSpans(spans: readonly Span[]): Span[] {
    const sorted = [...spans].sort((left, right) => left.start - right.start || right.end - left.end)
    const merged: Span[] = []
    let end = -1
    for (const span of sorted) {
      if (span.start < end) continue
      merged.push(span)
      end = span.end
    }
    return merged
  }

  export function scan(text: string): Span[] {
    if (text.length === 0) return []
    return mergeSpans(COMPILED.flatMap(({ pattern, regex }) => spansFor(pattern, regex, text)))
  }

  export function redactForLog(text: string): Result {
    const secrets = redact(text)
    const cards = PanDetect.scan(secrets.text)
    if (cards.length === 0) return secrets
    const counts = cards.reduce<Record<string, number>>(
      (acc, span) => ({ ...acc, [span.kind]: (acc[span.kind] ?? 0) + 1 }),
      { ...secrets.counts },
    )
    return { text: PanDetect.redact(secrets.text), counts }
  }

  export function redact(text: string): Result {
    const spans = scan(text)
    if (spans.length === 0) return { text, counts: {} }
    const counts: Record<string, number> = {}
    let cursor = 0
    const pieces: string[] = []
    for (const span of spans) {
      pieces.push(text.slice(cursor, span.start), `[REDACTED:${span.type}]`)
      counts[span.type] = (counts[span.type] ?? 0) + 1
      cursor = span.end
    }
    pieces.push(text.slice(cursor))
    return { text: pieces.join(""), counts }
  }
}
