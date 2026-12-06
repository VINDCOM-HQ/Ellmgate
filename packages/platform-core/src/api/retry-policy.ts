const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"])

const DELTA_SECONDS = /^\d+$/

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"

export const RETRY_AFTER_CAP_MS = 3_600_000

export function isIdempotentMethod(method: string): boolean {
  return IDEMPOTENT_METHODS.has(method.toUpperCase())
}

export function parseRetryAfterMs(raw: string | null | undefined, nowMs: number): number | null {
  const value = raw?.trim()
  if (!value) return null
  if (DELTA_SECONDS.test(value)) return Number(value) * 1_000
  const at = Date.parse(value)
  if (Number.isNaN(at)) return null
  return Math.max(0, at - nowMs)
}

export function cappedRetryAfterMs(raw: string | null | undefined, nowMs: number): number | null {
  const wait = parseRetryAfterMs(raw, nowMs)
  return wait === null ? null : Math.min(wait, RETRY_AFTER_CAP_MS)
}

export const BACKOFF_JITTER_FRACTION = 0.2

export function exponentialBackoffMs(
  attempt: number,
  baseMs: number,
  capMs: number,
  random: () => number = Math.random,
): number {
  if (baseMs <= 0) return 0
  const nominal = Math.min(baseMs * Math.pow(2, Math.max(0, attempt - 1)), capMs)
  const spread = 1 - BACKOFF_JITTER_FRACTION + 2 * BACKOFF_JITTER_FRACTION * Math.min(Math.max(random(), 0), 1)
  return Math.min(Math.round(nominal * spread), capMs)
}

export function headerValue(headers: Readonly<Record<string, unknown>>, name: string): string | undefined {
  const wanted = name.toLowerCase()
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === wanted)
  return typeof entry?.[1] === "string" ? entry[1] : undefined
}
