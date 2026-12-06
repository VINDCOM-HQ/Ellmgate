import { SecretScan } from "@vindcom/platform-core/security/secret-scan"
import type { ObservabilityLogEntry } from "@vindcom/platform-core/schemas/observability-log"
import { enterpriseScannersLoaded, getLoadedEnterpriseScanners } from "./enterprise-loader"
import { EMAIL_PATTERN } from "../../../scripts/log-safety"
import { redactFirstRunSetupCode } from "./first-run-setup-code-format"

export const REDACTED_VALUE = "[REDACTED]"
const MAX_REDACTION_DEPTH = 8
export const MAX_REDACTION_INPUT_CHARS = 8192
const TRUNCATION_MARKER = "...[truncated]"

const SENSITIVE_KEY_PATTERN =
  /(authorization|password|passwd|secret|token|bearer|cookie|api[-_]?key|apikey|credential|private[-_]?key|dpop|session[-_]?secret|session[-_]?prefix|prompt|completion)/i

export type TextRedactor = (text: string) => string

export function boundForRedaction(text: string): string {
  return text.length <= MAX_REDACTION_INPUT_CHARS
    ? text
    : `${text.slice(0, MAX_REDACTION_INPUT_CHARS)}${TRUNCATION_MARKER}`
}

function communityRedactor(text: string): string {
  return SecretScan.redactForLog(boundForRedaction(text)).text.replace(EMAIL_PATTERN, "[EMAIL REDACTED]")
}

export function activeTextRedactor(): TextRedactor {
  if (!enterpriseScannersLoaded()) return communityRedactor
  const { SecretsDetector, PiiDetector, RedactionScanner } = getLoadedEnterpriseScanners()
  const full: TextRedactor = RedactionScanner ? (text) => RedactionScanner.redact(text).text : (text) => text
  return (text) => PiiDetector.redact(SecretsDetector.redact(full(communityRedactor(text))))
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key)
}

function isScalarMeasure(key: string, value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    /^(?:(?:gen_ai\.usage|llm\.usage)\.)?(?:input|output|prompt|completion|reasoning|total|cache_read|cache_write)_tokens$/.test(
      key,
    )
  )
}

export function redactValue(value: unknown, redact: TextRedactor, depth = 0): unknown {
  if (typeof value === "string") return redact(boundForRedaction(value))
  if (depth >= MAX_REDACTION_DEPTH) return REDACTED_VALUE
  if (Array.isArray(value)) return value.map((item) => redactValue(item, redact, depth + 1))
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        isSensitiveKey(key) && !isScalarMeasure(key, item) ? REDACTED_VALUE : redactValue(item, redact, depth + 1),
      ]),
    )
  }
  return value
}

export function redactAttributes(
  attributes: Record<string, unknown>,
  redact: TextRedactor = activeTextRedactor(),
): Record<string, unknown> {
  const redacted = redactValue(attributes, redact)
  return redacted !== null && typeof redacted === "object" && !Array.isArray(redacted)
    ? (redacted as Record<string, unknown>)
    : {}
}

export function redactLogEntry(
  entry: ObservabilityLogEntry,
  redact: TextRedactor = activeTextRedactor(),
): ObservabilityLogEntry {
  return {
    ...entry,
    message: redactFirstRunSetupCode(redact(entry.message)),
    attributes: redactAttributes(entry.attributes ?? {}, redact),
  }
}

export function redactLogMessage(message: string): string {
  return activeTextRedactor()(message)
}
