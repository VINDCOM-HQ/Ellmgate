import { createHash } from "node:crypto"

const FIELD_SEPARATOR = String.fromCharCode(0x1e)

export function patternFingerprint(patterns: unknown): string | undefined {
  if (!Array.isArray(patterns)) return undefined
  const values = patterns.filter((entry): entry is string => typeof entry === "string")
  if (values.length === 0) return undefined
  const digest = createHash("sha256").update(values.join(FIELD_SEPARATOR), "utf8").digest("hex")
  return `sha256:${digest}`
}
