const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/

function randomHex(bytes: number): string {
  const buffer = crypto.getRandomValues(new Uint8Array(bytes))
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function nonZeroHex(bytes: number): string {
  const value = randomHex(bytes)
  return /^0+$/.test(value) ? nonZeroHex(bytes) : value
}

export function newTraceparent(): string {
  return `00-${nonZeroHex(16)}-${nonZeroHex(8)}-01`
}

export function isValidTraceparent(value: string): boolean {
  const match = TRACEPARENT_PATTERN.exec(value)
  if (!match) return false
  return !/^0+$/.test(match[1] ?? "") && !/^0+$/.test(match[2] ?? "")
}

export function traceIdOf(traceparent: string): string | null {
  return isValidTraceparent(traceparent) ? traceparent.slice(3, 35) : null
}
