import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { createHmac, hkdfSync } from "node:crypto"

let encryptionKey: string | null = "k".repeat(48)

mock.module("#runtime-env", () => ({
  env: () => {
    if (encryptionKey === null) throw new Error("Environment validation failed")
    return { ENCRYPTION_KEY: encryptionKey }
  },
}))

const { sessionFingerprint, bearerFingerprint, deriveFingerprintKey, SESSION_FINGERPRINT_INFO } = await import(
  "./session-fingerprint"
)

const SESSION_ID = "3f9a1c0d5e7b2a4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c"

function eightCharacterWindows(value: string): string[] {
  return Array.from({ length: value.length - 7 }, (_, index) => value.slice(index, index + 8))
}

describe("sessionFingerprint", () => {
  beforeEach(() => {
    encryptionKey = "k".repeat(48)
  })

  it("is a 16 hex character HMAC-SHA256 of the full id under an HKDF-derived key", () => {
    const key = Buffer.from(
      hkdfSync("sha256", Buffer.from("k".repeat(48)), Buffer.alloc(0), SESSION_FINGERPRINT_INFO, 32),
    )
    const expected = createHmac("sha256", key).update(`session\u0000${SESSION_ID}`).digest("hex").slice(0, 16)
    expect(sessionFingerprint(SESSION_ID)).toBe(expected)
    expect(deriveFingerprintKey("k".repeat(48)).equals(key)).toBe(true)
  })

  it("contains no 8-character piece of the session id", () => {
    const fingerprint = sessionFingerprint(SESSION_ID)
    for (const window of eightCharacterWindows(SESSION_ID)) expect(fingerprint).not.toContain(window)
  })

  it("is stable for one id and differs between ids that share a prefix", () => {
    const sibling = `${SESSION_ID.slice(0, 32)}${"0".repeat(32)}`
    expect(sessionFingerprint(SESSION_ID)).toBe(sessionFingerprint(SESSION_ID))
    expect(sessionFingerprint(SESSION_ID)).not.toBe(sessionFingerprint(sibling))
  })

  it("changes with the console key, so it cannot be recomputed without it", () => {
    const first = sessionFingerprint(SESSION_ID)
    encryptionKey = "j".repeat(48)
    expect(sessionFingerprint(SESSION_ID)).not.toBe(first)
  })

  it("still works with a per-process key when the console key is unavailable", () => {
    encryptionKey = null
    expect(sessionFingerprint(SESSION_ID)).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe("bearerFingerprint", () => {
  it("tells apart JWTs that share the same header", () => {
    const header = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9"
    const first = `${header}.eyJzdWIiOiJhIn0.c2ln`
    const second = `${header}.eyJzdWIiOiJiIn0.c2ln`
    expect(bearerFingerprint(first)).not.toBe(bearerFingerprint(second))
  })

  it("does not collide with the session fingerprint of the same value", () => {
    expect(bearerFingerprint(SESSION_ID)).not.toBe(sessionFingerprint(SESSION_ID))
  })
})

afterAll(() => {
  mock.restore()
})
