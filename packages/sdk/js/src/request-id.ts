export const REQUEST_ID_HEADER = "x-request-id"
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"

const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function timestampBytes(nowMs: number): Uint8Array {
  const millis = BigInt(Math.max(0, Math.floor(nowMs)))
  return Uint8Array.from({ length: 6 }, (_, index) => Number((millis >> BigInt(8 * (5 - index))) & 0xffn))
}

export function uuidV7(nowMs: number = Date.now()): string {
  const random = crypto.getRandomValues(new Uint8Array(10))
  const versioned = Uint8Array.from(random, (byte, index) => {
    if (index === 0) return 0x70 | (byte & 0x0f)
    if (index === 2) return 0x80 | (byte & 0x3f)
    return byte
  })
  const text = hex(timestampBytes(nowMs)) + hex(versioned)
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20, 32)}`
}

export function isUuidV7(value: string): boolean {
  return UUID_V7_PATTERN.test(value)
}

export function idempotencyKey(): string {
  return uuidV7()
}
