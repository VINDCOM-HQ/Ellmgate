import { SecretScan } from "./vendor/platform-core/security/secret-scan"

export type TextRedactor = (text: string) => string

export const MAX_INPUT_CHARS = 4096
export const MAX_MESSAGE_CHARS = 512
export const MAX_LOG_STRING_CHARS = 2048
const TRUNCATION_MARKER = "...[truncated]"

export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/

const STATEMENT_OPERATIONS = new Set([
  "select",
  "insert",
  "update",
  "delete",
  "with",
  "create",
  "alter",
  "drop",
  "truncate",
  "lock",
  "set",
  "begin",
  "commit",
  "rollback",
  "do",
  "call",
  "copy",
  "refresh",
  "vacuum",
  "analyze",
  "grant",
  "revoke",
  "comment",
])
const QUOTED_OR_BARE = String.raw`(?:"?[A-Za-z_][\w$]{0,62}"?\.)?"?([A-Za-z_][\w$]{0,62})"?`
const RELATION_PATTERNS: Readonly<Record<string, RegExp>> = {
  insert: new RegExp(String.raw`^\s*insert\s+into\s+${QUOTED_OR_BARE}`, "i"),
  update: new RegExp(String.raw`^\s*update\s+(?:only\s+)?${QUOTED_OR_BARE}`, "i"),
  delete: new RegExp(String.raw`^\s*delete\s+from\s+(?:only\s+)?${QUOTED_OR_BARE}`, "i"),
  select: new RegExp(String.raw`\bfrom\s+${QUOTED_OR_BARE}`, "i"),
  with: new RegExp(String.raw`\b(?:insert\s+into|update|delete\s+from|from)\s+${QUOTED_OR_BARE}`, "i"),
}

const INVISIBLE_OR_CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g
const FAILED_QUERY = /Failed query:\s*([\s\S]*)$/i
const PARAMS_TAIL = /\bparams?:\s[\s\S]*$/i
const PG_INVALID_INPUT =
  /(invalid input (?:syntax|value) for (?:type |enum )?[^:"\n]{1,120}):\s*"[^"\n]*(?:""[^"\n]*)*"?/gi
const PG_KEY_PREFIX = /\bKey \(/g
const PG_FAILING_ROW_PREFIX = /\bFailing row contains \(/g
const SQL_STRING_LITERAL = /'[^'\n]*(?:''[^'\n]*)*'?/g
const SYNTAX_ERROR_TOKEN = /\bat or near "([^"\n]{0,200})"/g
const SAFE_SYNTAX_TOKEN = /^(?:[A-Za-z_][A-Za-z0-9_]{0,62}|[(),;.*=<>!+\-[\]]{1,3}|'\[LITERAL\]')$/
const FILE_URL = /\bfile:\/\/\/?[^\s'"()<>]+/gi
const WINDOWS_PATH = /\b[A-Za-z]:[\\/](?:[^\\/\r\n'"()<>]*[\\/])*[^\s\\/'"()<>]*/g
const POSIX_PATH = /(?<![\w:/.])\/(?:[^\s'"()<>/:]+\/)+[^\s'"()<>:]*/g

const PRIVATE_KEY_BLOCK = /-----BEGIN[ A-Z]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END[ A-Z]{0,40}PRIVATE KEY-----|$)/g
const ELLMGATE_TOKENS = /\b(?:ek\d{1,3}:|egt_|igk_)[A-Za-z0-9+/=_.:-]+/g
const SK_KEY = /\bsk-[A-Za-z0-9_-]{8,}/g
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g
export const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}(?![A-Za-z0-9-])/g
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const LONG_HEX = /\b[0-9a-f]{32,}\b/gi
const TOKEN_LIKE_RUN = /[A-Za-z0-9+/_=-]{24,}/g

function looksLikeToken(run: string): boolean {
  const mixedCaseWithDigit = /[a-z]/.test(run) && /[A-Z]/.test(run) && /[0-9]/.test(run)
  return mixedCaseWithDigit || (run.length >= 40 && /[0-9+/]/.test(run))
}

function redactShortTokens(text: string): string {
  return text
    .replace(ELLMGATE_TOKENS, "[TOKEN REDACTED]")
    .replace(JWT, "[TOKEN REDACTED]")
    .replace(BEARER, "Bearer [TOKEN REDACTED]")
    .replace(SK_KEY, "[TOKEN REDACTED]")
}

function redactIdentifiers(text: string): string {
  return text
    .replace(EMAIL_PATTERN, "[EMAIL REDACTED]")
    .replace(UUID, "[ID REDACTED]")
    .replace(LONG_HEX, "[HEX REDACTED]")
    .replace(TOKEN_LIKE_RUN, (run) => (looksLikeToken(run) ? "[REDACTED]" : run))
}

function baselineRedact(text: string): string {
  const withoutKeys = text.replace(PRIVATE_KEY_BLOCK, "[PRIVATE KEY REDACTED]")
  return redactIdentifiers(redactShortTokens(SecretScan.redact(withoutKeys).text))
}

export function redactText(text: string, redact?: TextRedactor): string {
  return baselineRedact(redact ? redact(text) : text)
}

export function neutraliseControlChars(text: string): string {
  return text.replace(INVISIBLE_OR_CONTROL, (char) => {
    const code = char.charCodeAt(0)
    return code < 0x100 ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`
  })
}

export function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`
}

export function summarizeStatement(sql: string): { operation?: string; relation?: string } {
  const bounded = sql.slice(0, MAX_INPUT_CHARS)
  const keyword = /^\s*\(?\s*([A-Za-z]{1,16})/.exec(bounded)?.[1]?.toLowerCase()
  if (!keyword || !STATEMENT_OPERATIONS.has(keyword)) return {}
  const relation = RELATION_PATTERNS[keyword]?.exec(bounded)?.[1]
  return relation && IDENTIFIER.test(relation) ? { operation: keyword, relation } : { operation: keyword }
}

function stripFailedQuery(text: string): string {
  const failed = FAILED_QUERY.exec(text)
  if (!failed) return text.replace(PARAMS_TAIL, "params: [REDACTED]")
  const statement = summarizeStatement((failed[1] ?? "").replace(PARAMS_TAIL, ""))
  const shape = [statement.operation, statement.relation].filter(Boolean).join(" ")
  return `${text.slice(0, failed.index)}Failed query${shape ? ` (${shape})` : ""}`
}

function closingIndex(text: string, from: number): number {
  let depth = 1
  for (let index = from; index < text.length; index += 1) {
    const char = text[index]
    if (char === "(") depth += 1
    if (char === ")") depth -= 1
    if (depth === 0) return index + 1
  }
  return text.length
}

function redactParenthesised(
  text: string,
  prefix: RegExp,
  render: (text: string, start: number, prefixEnd: number) => { output: string; end: number },
): string {
  const pieces: string[] = []
  let cursor = 0
  for (const match of text.matchAll(prefix)) {
    const start = match.index ?? 0
    if (start < cursor) continue
    const rendered = render(text, start, start + match[0].length)
    pieces.push(text.slice(cursor, start), rendered.output)
    cursor = rendered.end
  }
  pieces.push(text.slice(cursor))
  return pieces.join("")
}

function renderKeyValue(text: string, start: number, prefixEnd: number): { output: string; end: number } {
  const columnsEnd = closingIndex(text, prefixEnd)
  const columns = text.slice(prefixEnd, Math.max(prefixEnd, columnsEnd - 1))
  if (!text.startsWith("=(", columnsEnd)) return { output: text.slice(start, columnsEnd), end: columnsEnd }
  return { output: `Key (${columns})=([VALUE REDACTED])`, end: closingIndex(text, columnsEnd + 2) }
}

function renderFailingRow(text: string, _start: number, prefixEnd: number): { output: string; end: number } {
  return { output: "Failing row contains ([VALUE REDACTED])", end: closingIndex(text, prefixEnd) }
}

function stripPostgresValues(text: string): string {
  const inputs = text.replace(PG_INVALID_INPUT, "$1: [VALUE REDACTED]")
  return redactParenthesised(
    redactParenthesised(inputs, PG_KEY_PREFIX, renderKeyValue),
    PG_FAILING_ROW_PREFIX,
    renderFailingRow,
  )
}

export function stripSqlLiterals(text: string): string {
  return text
    .replace(SQL_STRING_LITERAL, "'[LITERAL]'")
    .replace(SYNTAX_ERROR_TOKEN, (whole, token: string) =>
      SAFE_SYNTAX_TOKEN.test(token) ? whole : 'at or near "[TOKEN]"',
    )
}

function stripPaths(text: string): string {
  return text.replace(FILE_URL, "[PATH]").replace(WINDOWS_PATH, "[PATH]").replace(POSIX_PATH, "[PATH]")
}

export function sanitizeErrorText(text: string, redact?: TextRedactor): string {
  const bounded = text.slice(0, MAX_INPUT_CHARS)
  const stripped = stripPaths(stripPostgresValues(stripFailedQuery(bounded)))
  return cap(neutraliseControlChars(redactText(stripped, redact)).trim(), MAX_MESSAGE_CHARS)
}

export function sanitizeLogString(text: string, redact?: TextRedactor): string {
  return cap(neutraliseControlChars(redactText(text.slice(0, MAX_INPUT_CHARS), redact)), MAX_LOG_STRING_CHARS)
}
