import { createHmac, hkdfSync, randomBytes } from "node:crypto"
import { env } from "#runtime-env"

export const SESSION_FINGERPRINT_INFO = "ellmgate/admin-console/log-fingerprint/v1"
export const SESSION_FINGERPRINT_HEX_CHARS = 16

const KEY_BYTES = 32

type DerivedKey = { readonly material: string; readonly key: Buffer }

let derived: DerivedKey | null = null
let processKey: Buffer | null = null

function consoleKeyMaterial(): string | null {
  try {
    const material: unknown = env().ENCRYPTION_KEY
    return typeof material === "string" && material.length > 0 ? material : null
  } catch {
    return null
  }
}

function processFallbackKey(): Buffer {
  if (processKey === null) processKey = randomBytes(KEY_BYTES)
  return processKey
}

export function deriveFingerprintKey(material: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", Buffer.from(material, "utf8"), Buffer.alloc(0), SESSION_FINGERPRINT_INFO, KEY_BYTES),
  )
}

function fingerprintKey(): Buffer {
  const material = consoleKeyMaterial()
  if (material === null) return processFallbackKey()
  if (derived?.material !== material) derived = { material, key: deriveFingerprintKey(material) }
  return derived.key
}

function fingerprint(domain: string, value: string): string {
  return createHmac("sha256", fingerprintKey())
    .update(`${domain}\u0000${value}`, "utf8")
    .digest("hex")
    .slice(0, SESSION_FINGERPRINT_HEX_CHARS)
}

export function sessionFingerprint(sessionId: string): string {
  return fingerprint("session", sessionId)
}

export function bearerFingerprint(token: string): string {
  return fingerprint("bearer", token)
}
