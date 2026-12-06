import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"

export namespace Ed25519Key {
  const P = 2n ** 255n - 19n
  const COFACTOR_DOUBLINGS = 3

  type Point = readonly [bigint, bigint]

  function mod(value: bigint): bigint {
    const reduced = value % P
    return reduced < 0n ? reduced + P : reduced
  }

  function power(base: bigint, exponent: bigint): bigint {
    let result = 1n
    let current = mod(base)
    let remaining = exponent
    while (remaining > 0n) {
      if (remaining & 1n) result = (result * current) % P
      current = (current * current) % P
      remaining >>= 1n
    }
    return result
  }

  function invert(value: bigint): bigint {
    return power(value, P - 2n)
  }

  const D = mod(-121665n * invert(121666n))
  const SQRT_MINUS_ONE = power(2n, (P - 1n) / 4n)

  function littleEndian(bytes: Uint8Array): bigint {
    let value = 0n
    for (let index = bytes.length - 1; index >= 0; index--) value = (value << 8n) | BigInt(bytes[index] ?? 0)
    return value
  }

  function decode(bytes: Uint8Array): Point | null {
    const last = bytes[31] ?? 0
    const sign = last >> 7
    const y = littleEndian(Uint8Array.from([...bytes.slice(0, 31), last & 0x7f]))
    if (y >= P) return null
    const u = mod(y * y - 1n)
    const v = mod(D * y * y + 1n)
    const square = mod(u * invert(v))
    let x = power(square, (P + 3n) / 8n)
    if (mod(x * x - square) !== 0n) x = mod(x * SQRT_MINUS_ONE)
    if (mod(x * x - square) !== 0n) return null
    if (x === 0n && sign === 1) return null
    return [Number(x & 1n) === sign ? x : mod(-x), y]
  }

  function add(a: Point, b: Point): Point {
    const t = mod(D * a[0] * b[0] * a[1] * b[1])
    return [mod((a[0] * b[1] + b[0] * a[1]) * invert(1n + t)), mod((a[1] * b[1] + a[0] * b[0]) * invert(1n - t))]
  }

  export function isAcceptable(publicKey: string): boolean {
    const bytes = EnrollmentProtocol.decodeFixed(publicKey, 32)
    if (!bytes) return false
    const point = decode(bytes)
    if (!point) return false
    let multiple: Point = point
    for (let step = 0; step < COFACTOR_DOUBLINGS; step++) multiple = add(multiple, multiple)
    return !(multiple[0] === 0n && multiple[1] === 1n)
  }
}
