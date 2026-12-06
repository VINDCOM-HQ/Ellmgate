export type AuditRecord = object

function readField(source: AuditRecord | null | undefined, key: string): unknown {
  if (!source || !(key in source)) return undefined
  return (source as Readonly<Record<string, unknown>>)[key]
}

export type AuditDiff = {
  readonly before: Record<string, unknown> | null
  readonly after: Record<string, unknown> | null
  readonly changed: readonly string[]
}

export const AUDIT_REDACTED = "[REDACTED]"

const CREDENTIAL_FRAGMENTS = [
  "secret",
  "token",
  "password",
  "passphrase",
  "credential",
  "cookie",
  "authorization",
] as const

const CONTENT_FRAGMENTS = ["prompt", "content", "message", "body", "transcript"] as const

const MAX_STRING_LENGTH = 256
const MAX_ARRAY_ITEMS = 50
const MAX_DEPTH = 4

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "")
}

function isContentKey(key: string): boolean {
  const normalised = normaliseKey(key)
  return CONTENT_FRAGMENTS.some((fragment) => normalised.includes(fragment))
}

function isCredentialKey(key: string): boolean {
  const normalised = normaliseKey(key)
  if (normalised.endsWith("key") || normalised.endsWith("keys")) return true
  return CREDENTIAL_FRAGMENTS.some((fragment) => normalised.includes(fragment))
}

export function isSensitiveAuditKey(key: string): boolean {
  return isContentKey(key) || isCredentialKey(key)
}

function sanitiseCredential(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === "boolean" || typeof value === "number") return value
  if (depth < MAX_DEPTH && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([nestedKey, nestedValue]) => [
        nestedKey,
        sanitiseCredential(nestedValue, depth + 1),
      ]),
    )
  }
  return maskSensitive(value)
}

function isWebhookKey(key: string): boolean {
  return normaliseKey(key).includes("webhook")
}

function hasValue(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === "string") return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

function maskSensitive(value: unknown): string | null {
  return hasValue(value) ? AUDIT_REDACTED : null
}

function webhookHost(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null
  try {
    return new URL(value).host || AUDIT_REDACTED
  } catch {
    return AUDIT_REDACTED
  }
}

function truncate(value: string): string {
  return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}...` : value
}

function sanitiseValue(key: string, value: unknown, depth: number): unknown {
  if (isWebhookKey(key)) return webhookHost(value)
  if (isContentKey(key)) return maskSensitive(value)
  if (isCredentialKey(key)) return sanitiseCredential(value, depth)
  return sanitiseNested(value, depth)
}

function sanitiseNested(value: unknown, depth: number): unknown {
  if (value === undefined) return null
  if (value === null || typeof value === "number" || typeof value === "boolean") return value
  if (typeof value === "string") return truncate(value)
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "bigint") return value.toString()
  if (depth >= MAX_DEPTH) return AUDIT_REDACTED
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitiseNested(item, depth + 1))
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([nestedKey, nestedValue]) => [
        nestedKey,
        sanitiseValue(nestedKey, nestedValue, depth + 1),
      ]),
    )
  }
  return null
}

function rawFingerprint(source: AuditRecord | null | undefined, key: string): string {
  const value = readField(source, key)
  if (value === undefined || value === null) return "null"
  if (typeof value === "bigint") return value.toString()
  try {
    return JSON.stringify(value) ?? "null"
  } catch {
    return String(value)
  }
}

export function auditSnapshot(
  source: AuditRecord | null | undefined,
  keys: readonly string[],
): Record<string, unknown> | null {
  if (!source) return null
  return Object.fromEntries(
    keys.filter((key) => key in source).map((key) => [key, sanitiseValue(key, readField(source, key), 0)]),
  )
}

export function auditDiff(
  before: AuditRecord | null | undefined,
  after: AuditRecord | null | undefined,
  keys: readonly string[],
): AuditDiff {
  const beforeSnapshot = auditSnapshot(before, keys)
  const afterSnapshot = auditSnapshot(after, keys)
  const changed = keys.filter((key) => rawFingerprint(before, key) !== rawFingerprint(after, key))
  return { before: beforeSnapshot, after: afterSnapshot, changed }
}
