import {
  IDENTIFIER,
  MAX_INPUT_CHARS,
  neutraliseControlChars,
  redactText,
  sanitizeErrorText,
  sanitizeLogString,
  stripSqlLiterals,
  summarizeStatement,
  type TextRedactor,
} from "./log-text-redaction"

export {
  EMAIL_PATTERN,
  IDENTIFIER,
  MAX_INPUT_CHARS,
  MAX_LOG_STRING_CHARS,
  MAX_MESSAGE_CHARS,
  neutraliseControlChars,
  redactText,
  sanitizeErrorText,
  sanitizeLogString,
  summarizeStatement,
  type TextRedactor,
} from "./log-text-redaction"

export interface LogSafetyOptions {
  readonly includeStack: boolean
  readonly redact?: TextRedactor
  readonly scrubStrings?: boolean
}

export interface SafeErrorShape {
  name: string
  code?: string
  message?: string
  dbOperation?: string
  dbRelation?: string
  dbConstraint?: string
  dbTable?: string
  dbColumn?: string
  causes?: string[]
  fields?: Record<string, string | number | boolean>
  stack?: string[]
}

export type ErrorDescriber = (error: unknown, options: LogSafetyOptions) => SafeErrorShape

export const MAX_CAUSE_DEPTH = 4
export const MAX_STACK_FRAMES = 10
export const MAX_FRAME_CHARS = 200
export const MAX_FIELDS = 10
const MAX_CONTEXT_DEPTH = 6
const MAX_ARRAY_ITEMS = 50
const MAX_OBJECT_KEYS = 64
const UNSERIALIZABLE = "UnserializableError"
const REDACTED = "[REDACTED]"

export const ERROR_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/
export const ERROR_CODE = /^(?:[0-9][0-9A-Z]{4}|[A-Z]{2}[0-9]{3}|[A-Z][A-Z0-9_]{1,47})$/
const SQLSTATE = /^(?:[0-9][0-9A-Z]{4}|[A-Z]{2}[0-9]{3})$/
const VALUE_FREE_SQLSTATE_CLASS = /^(?:42|3F|3D)/
const DATABASE_ERROR_NAME = /^(?:Postgres|Drizzle|Database|Pg)/
const SAFE_FIELD_STRING = /^[A-Za-z0-9_.-]{1,32}$/
const SENSITIVE_FIELD_KEY =
  /(authorization|password|passwd|secret|token|bearer|cookie|api[-_]?key|credential|private[-_]?key|session|email|user|subject|sub$|sid$|ip$|address|phone|payload|body|args|value|data|detail|where|query|param)/i
const SENSITIVE_CONTEXT_KEY =
  /(authorization|password|passwd|secret|token|bearer|cookie|api[-_]?key|apikey|credential|private[-_]?key|dpop|session[-_]?secret|prompt|completion)/i
const SCALAR_MEASURE_KEY =
  /^(?:(?:gen_ai\.usage|llm\.usage)\.)?(?:input|output|prompt|completion|reasoning|total|cache_read|cache_write)_tokens$/
const RESERVED_FIELD_KEYS = new Set(["name", "code", "message", "stack", "cause", "errno", "syscall"])
const ERROR_TEXT_KEYS = new Set(["err", "cause", "reason", "detail", "error"])

type ErrorFields = Readonly<Record<string, unknown>>

function fieldsOf(value: unknown): ErrorFields | undefined {
  return value !== null && typeof value === "object" ? (value as ErrorFields) : undefined
}

function stringField(fields: ErrorFields | undefined, key: string): string | undefined {
  const value = fields?.[key]
  return typeof value === "string" ? value : undefined
}

function matching(value: string | undefined, pattern: RegExp): string | undefined {
  return value !== undefined && pattern.test(value) ? value : undefined
}

function isSecretFree(value: string, redact?: TextRedactor): boolean {
  return redactText(value, redact) === value
}

const FRAME_WITH_LOCATION = /^at (.{0,120}?)\s*\((.{0,400})\)$/

function frameBasename(location: string): string {
  return location.split(/[\\/]/).at(-1) ?? ""
}

function safeFrame(frame: string): string {
  const located = FRAME_WITH_LOCATION.exec(frame)
  const rewritten = located
    ? `at ${located[1]} (${frameBasename(located[2] ?? "")})`
    : `at ${frameBasename(frame.slice(3))}`
  return neutraliseControlChars(rewritten).slice(0, MAX_FRAME_CHARS)
}

export function safeStackFrames(stack: string | undefined): string[] | undefined {
  if (!stack) return undefined
  const frames = stack
    .slice(0, MAX_INPUT_CHARS * 4)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .slice(0, MAX_STACK_FRAMES)
    .map(safeFrame)
  return frames.length > 0 ? frames : undefined
}

function causeChain(error: unknown): ErrorFields[] {
  const chain: ErrorFields[] = []
  let current = fieldsOf(fieldsOf(error)?.cause)
  while (current && chain.length < MAX_CAUSE_DEPTH && current !== error && !chain.includes(current)) {
    chain.push(current)
    current = fieldsOf(current.cause)
  }
  return chain
}

function errorName(error: unknown, redact?: TextRedactor): string {
  if (!(error instanceof Error)) return "NonErrorThrown"
  const declared = error.name !== "Error" ? error.name : error.constructor.name
  const valid = matching(declared, ERROR_NAME)
  return valid && isSecretFree(valid, redact) ? valid : "Error"
}

function firstCode(chain: readonly ErrorFields[], redact?: TextRedactor): string | undefined {
  return chain
    .map((fields) => matching(stringField(fields, "code"), ERROR_CODE))
    .find((code): code is string => code !== undefined && isSecretFree(code, redact))
}

function firstMatch(chain: readonly ErrorFields[], keys: readonly string[], pattern: RegExp): string | undefined {
  for (const fields of chain) {
    for (const key of keys) {
      const value = matching(stringField(fields, key), pattern)
      if (value) return value
    }
  }
  return undefined
}

function isDatabaseError(fields: ErrorFields): boolean {
  if ("params" in fields || "parameters" in fields || typeof fields.query === "string") return true
  const code = stringField(fields, "code")
  if (!code || !SQLSTATE.test(code)) return false
  return DATABASE_ERROR_NAME.test(stringField(fields, "name") ?? "") || "severity" in fields || "routine" in fields
}

function nonEmpty(text: string): string | undefined {
  return text.length > 0 ? text : undefined
}

function messageFor(error: unknown, chain: readonly ErrorFields[], code: string | undefined, redact?: TextRedactor) {
  if (!(error instanceof Error) && typeof error !== "string") return undefined
  if (chain.some(isDatabaseError)) {
    if (!code || !SQLSTATE.test(code) || !VALUE_FREE_SQLSTATE_CLASS.test(code)) return undefined
    const carrier = chain.find((fields) => fields.code === code)
    const raw = stringField(carrier, "message")
    return raw ? nonEmpty(sanitizeErrorText(stripSqlLiterals(raw.slice(0, MAX_INPUT_CHARS)), redact)) : undefined
  }
  return nonEmpty(sanitizeErrorText(error instanceof Error ? error.message : String(error), redact))
}

function safePrimitive(value: unknown, redact?: TextRedactor): string | number | boolean | undefined {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && SAFE_FIELD_STRING.test(value) && isSecretFree(value, redact)) return value
  return undefined
}

function boundedEntries(value: object): [string, unknown][] {
  const record = value as Readonly<Record<string, unknown>>
  return Object.keys(value)
    .slice(0, MAX_OBJECT_KEYS)
    .map((key): [string, unknown] => [key, record[key]])
}

function primitiveFields(
  own: ErrorFields,
  redact?: TextRedactor,
): Record<string, string | number | boolean> | undefined {
  const entries = boundedEntries(own)
    .filter(([key]) => IDENTIFIER.test(key) && !RESERVED_FIELD_KEYS.has(key) && !SENSITIVE_FIELD_KEY.test(key))
    .flatMap(([key, value]): [string, string | number | boolean][] => {
      const safe = safePrimitive(value, redact)
      return safe === undefined ? [] : [[key, safe]]
    })
    .slice(0, MAX_FIELDS)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function describeUnsafe(error: unknown, options: LogSafetyOptions): SafeErrorShape {
  const own = fieldsOf(error)
  const causes = causeChain(error)
  const chain = own ? [own, ...causes] : causes
  const code = firstCode(chain, options.redact)
  const statement = summarizeStatement(firstMatch(chain, ["query"], /[\s\S]/) ?? "")
  const isError = error instanceof Error
  const message = messageFor(error, chain, code, options.redact)
  const constraint = firstMatch(chain, ["constraint_name", "constraint"], IDENTIFIER)
  const table = firstMatch(chain, ["table_name", "table"], IDENTIFIER)
  const column = firstMatch(chain, ["column_name", "column"], IDENTIFIER)
  const fields = !isError && own ? primitiveFields(own, options.redact) : undefined
  const stack = options.includeStack && isError ? safeStackFrames(stringField(own, "stack")) : undefined
  return {
    name: errorName(error, options.redact),
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(statement.operation ? { dbOperation: statement.operation } : {}),
    ...(statement.relation ? { dbRelation: statement.relation } : {}),
    ...(constraint ? { dbConstraint: constraint } : {}),
    ...(table ? { dbTable: table } : {}),
    ...(column ? { dbColumn: column } : {}),
    ...(causes.length > 0 ? { causes: causes.map((cause) => errorName(cause, options.redact)) } : {}),
    ...(fields ? { fields } : {}),
    ...(stack ? { stack } : {}),
  }
}

export function describeErrorRecord(error: unknown, options: LogSafetyOptions): SafeErrorShape {
  try {
    return describeUnsafe(error, options)
  } catch {
    return { name: UNSERIALIZABLE }
  }
}

function summaryOf(record: SafeErrorShape): string {
  const code = record.code ? ` [${record.code}]` : ""
  const message = record.message ? `: ${record.message}` : ""
  return `${record.name}${code}${message}`
}

export function safeErrorLogFields(
  error: unknown,
  options: LogSafetyOptions,
  describe: ErrorDescriber = describeErrorRecord,
): Record<string, unknown> {
  try {
    if (typeof error === "string") return { error: sanitizeErrorText(error, options.redact) }
    const record = describe(error, options)
    return {
      error: summaryOf(record),
      errorName: record.name,
      ...(record.code ? { errorCode: record.code } : {}),
      ...(record.dbOperation ? { dbOperation: record.dbOperation } : {}),
      ...(record.dbRelation ? { dbRelation: record.dbRelation } : {}),
      ...(record.dbConstraint ? { dbConstraint: record.dbConstraint } : {}),
      ...(record.dbTable ? { dbTable: record.dbTable } : {}),
      ...(record.dbColumn ? { dbColumn: record.dbColumn } : {}),
      ...(record.causes ? { errorCauses: record.causes } : {}),
      ...(record.fields ? { errorFields: record.fields } : {}),
      ...(record.stack ? { errorStack: record.stack } : {}),
    }
  } catch {
    return { error: UNSERIALIZABLE, errorName: UNSERIALIZABLE }
  }
}

export function isErrorLike(value: object): boolean {
  const fields = value as ErrorFields
  return (
    value instanceof Error ||
    typeof fields.stack === "string" ||
    typeof fields.query === "string" ||
    "params" in value ||
    "parameters" in value ||
    SQLSTATE.test(stringField(fields, "code") ?? "")
  )
}

interface WalkState {
  readonly options: LogSafetyOptions
  readonly describe: ErrorDescriber
  readonly ancestors: WeakSet<object>
}

function stackEntry(value: unknown, state: WalkState): [string, unknown][] {
  if (!state.options.includeStack || typeof value !== "string") return []
  const frames = safeStackFrames(value)
  return frames ? [["errorStack", frames]] : []
}

function leaf(value: unknown, state: WalkState): unknown {
  if (typeof value === "string") {
    return state.options.scrubStrings ? sanitizeLogString(value, state.options.redact) : neutraliseControlChars(value)
  }
  if (typeof value === "bigint") return value.toString()
  if (typeof value === "function" || typeof value === "symbol") return `[${typeof value}]`
  return value
}

function walkObject(value: object, depth: number, state: WalkState): unknown {
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => walk(item, depth + 1, state))
    return value.length > MAX_ARRAY_ITEMS ? [...items, `[+${value.length - MAX_ARRAY_ITEMS} more]`] : items
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "[Invalid Date]" : value.toISOString()
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `[Binary ${value.byteLength} bytes]`
  return Object.fromEntries(boundedEntries(value).flatMap(([key, item]) => entry(key, item, depth + 1, state)))
}

function walk(value: unknown, depth: number, state: WalkState): unknown {
  try {
    if (value === null || typeof value !== "object") return leaf(value, state)
    if (isErrorLike(value)) return safeErrorLogFields(value, state.options, state.describe)
    if (state.ancestors.has(value)) return "[Circular]"
    if (depth >= MAX_CONTEXT_DEPTH) return "[MaxDepth]"
    state.ancestors.add(value)
    const walked = walkObject(value, depth, state)
    state.ancestors.delete(value)
    return walked
  } catch {
    return "[Unserializable]"
  }
}

function isRedactedKey(key: string, value: unknown, state: WalkState): boolean {
  if (!state.options.scrubStrings || !SENSITIVE_CONTEXT_KEY.test(key)) return false
  return !(typeof value === "number" && SCALAR_MEASURE_KEY.test(key))
}

function entry(key: string, value: unknown, depth: number, state: WalkState): [string, unknown][] {
  if (key === "stack") return stackEntry(value, state)
  if (isRedactedKey(key, value, state)) return [[key, REDACTED]]
  if (ERROR_TEXT_KEYS.has(key) && typeof value === "string") {
    return [[key, sanitizeErrorText(value, state.options.redact)]]
  }
  return [[key, walk(value, depth, state)]]
}

function topLevelEntries(key: string, value: unknown, state: WalkState): [string, unknown][] {
  if (key !== "error") return entry(key, value, 1, state)
  if (value === undefined || value === null) return []
  return Object.entries(safeErrorLogFields(value, state.options, state.describe))
}

export function sanitizeLogContext(
  context: Record<string, unknown> | undefined,
  options: LogSafetyOptions,
  describe: ErrorDescriber = describeErrorRecord,
): Record<string, unknown> | undefined {
  if (context === undefined || context === null) return undefined
  const state: WalkState = { options, describe, ancestors: new WeakSet<object>() }
  try {
    state.ancestors.add(context)
    const entries = boundedEntries(context).flatMap(([key, value]) => {
      try {
        return topLevelEntries(key, value, state)
      } catch {
        return [[key, "[Unserializable]"] as [string, unknown]]
      }
    })
    return Object.fromEntries(entries)
  } catch {
    return { error: UNSERIALIZABLE, errorName: UNSERIALIZABLE }
  }
}
