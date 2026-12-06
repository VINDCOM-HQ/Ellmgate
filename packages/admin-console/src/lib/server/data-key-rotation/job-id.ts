import { now } from "@vindcom/admin-console-core/clock"

const TIMESTAMP_BYTES = 6
const VERSION_7 = 0x70
const VARIANT_RFC_4122 = 0x80

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function uuidV7(at: Date = now()): string {
  const random = crypto.getRandomValues(new Uint8Array(16 - TIMESTAMP_BYTES))
  const millis = BigInt(at.getTime())
  const timestamp = Array.from({ length: TIMESTAMP_BYTES }, (_, index) =>
    Number((millis >> BigInt(8 * (TIMESTAMP_BYTES - 1 - index))) & 0xffn),
  )
  const bytes = Uint8Array.from([
    ...timestamp,
    VERSION_7 | ((random[0] ?? 0) & 0x0f),
    random[1] ?? 0,
    VARIANT_RFC_4122 | ((random[2] ?? 0) & 0x3f),
    ...random.slice(3),
  ])
  const text = hex(bytes)
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`
}
