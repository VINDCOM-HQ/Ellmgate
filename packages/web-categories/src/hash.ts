import { createHash } from "node:crypto"

export const HASH_HEX_LENGTH = 16

const HASH_HEX = /^[0-9a-f]{16}$/

export function domainHash(domain: string): bigint {
  const digest = createHash("sha256").update(domain, "utf8").digest()
  return digest.readBigUInt64BE(0)
}

export function hashToHex(hash: bigint): string {
  return hash.toString(16).padStart(HASH_HEX_LENGTH, "0")
}

export function domainHashHex(domain: string): string {
  return hashToHex(domainHash(domain))
}

export function isHashHex(value: string): boolean {
  return HASH_HEX.test(value)
}

export function hexToHash(value: string): bigint {
  if (!isHashHex(value)) throw new Error("A domain hash must be 16 lower-case hex characters")
  return BigInt(`0x${value}`)
}

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}
