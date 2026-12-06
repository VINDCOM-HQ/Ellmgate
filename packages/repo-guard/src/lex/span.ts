export type CommentSpan = {
  readonly start: number
  readonly end: number
  readonly text: string
}

export function spanOf(source: string, start: number, end: number): CommentSpan {
  return { start, end, text: source.slice(start, end) }
}

export function uniqueSpans(spans: readonly CommentSpan[]): CommentSpan[] {
  const sorted = [...spans].sort((left, right) => left.start - right.start || right.end - left.end)
  return sorted.reduce<CommentSpan[]>((kept, span) => {
    const last = kept.at(-1)
    return last !== undefined && last.end > span.start ? kept : [...kept, span]
  }, [])
}

const TOOLCHAIN_DIRECTIVES: readonly RegExp[] = [
  /^\/\/\/\s*<reference\s[^>]*\/>\s*$/,
  /^\/\*\s*[#@]__PURE__\s*\*\/$/,
  /^\/\*\s*@vite-ignore\s*\*\/$/,
  /^\/\/\s*@refresh reload\s*$/,
  /^\/\*\*?\s*@jsxImportSource\s+[\w@/.-]+\s*\*\/$/,
  /^\/\/[#@]\s*sourceMappingURL=\S+$/,
]

export function isToolchainDirective(text: string): boolean {
  const trimmed = text.trim()
  return TOOLCHAIN_DIRECTIVES.some((pattern) => pattern.test(trimmed))
}

const SUPPRESSION_TOKENS: readonly string[] = [
  "@ts-ignore",
  "@ts-expect-error",
  "@ts-nocheck",
  "eslint-disable",
  "eslint-enable",
  "biome-ignore",
  "prettier-ignore",
  "istanbul ignore",
  "c8 ignore",
  "v8 ignore",
  "NOSONAR",
  "nosemgrep",
  "gitleaks:allow",
  "trufflehog:ignore",
  "svelte-ignore",
  "noqa",
  "deno-lint-ignore",
  "shellcheck disable",
  "hadolint ignore",
  "zizmor: ignore",
  "pragma: allowlist",
]

export function suppressionToken(text: string): string | null {
  const lower = text.toLowerCase()
  return SUPPRESSION_TOKENS.find((token) => lower.includes(token.toLowerCase())) ?? null
}
