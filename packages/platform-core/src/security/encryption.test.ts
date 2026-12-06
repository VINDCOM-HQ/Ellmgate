import { describe, expect, it } from "bun:test"
import { Encryption } from "./encryption"

const KEY = "a1b2c3d4e5f6070809101112131415161718192021222324252627282930313f"
const OTHER_KEY = "ffeeddccbbaa99887766554433221100112233445566778899aabbccddeeff00"

function aad(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

describe("Encryption.encrypt / decrypt (unchanged v1 surface)", () => {
  it("round-trips plaintext", async () => {
    const enc = await Encryption.encrypt("hello-secret", KEY)
    expect(enc.includes("hello-secret")).toBe(false)
    expect(await Encryption.decrypt(enc, KEY)).toBe("hello-secret")
  })

  it("fails under a different key", async () => {
    const enc = await Encryption.encrypt("hello-secret", KEY)
    await expect(Encryption.decrypt(enc, OTHER_KEY)).rejects.toThrow()
  })

  it("rejects a key shorter than 32 characters", async () => {
    await expect(Encryption.encrypt("x", "short")).rejects.toThrow(/at least 32 characters/)
  })
})

describe("Encryption.encryptAad / decryptAad", () => {
  it("round-trips plaintext when the AAD matches", async () => {
    const enc = await Encryption.encryptAad("token-value", KEY, aad("tenant=t1|user=alice"))
    expect(enc.includes("token-value")).toBe(false)
    expect(await Encryption.decryptAad(enc, KEY, aad("tenant=t1|user=alice"))).toBe("token-value")
  })

  it("produces distinct ciphertext for identical inputs (random IV)", async () => {
    const a = await Encryption.encryptAad("token-value", KEY, aad("ctx"))
    const b = await Encryption.encryptAad("token-value", KEY, aad("ctx"))
    expect(a).not.toBe(b)
  })

  it("fails authentication when the AAD differs by a single byte", async () => {
    const enc = await Encryption.encryptAad("token-value", KEY, aad("tenant=t1|user=alice"))
    await expect(Encryption.decryptAad(enc, KEY, aad("tenant=t1|user=alicf"))).rejects.toThrow(
      Encryption.AuthenticationError,
    )
  })

  it("fails authentication when no AAD binding is attempted via the v1 path", async () => {
    const enc = await Encryption.encryptAad("token-value", KEY, aad("ctx"))
    await expect(Encryption.decrypt(enc, KEY)).rejects.toThrow()
  })

  it("cannot decrypt an AAD-bound blob under a different key", async () => {
    const enc = await Encryption.encryptAad("token-value", KEY, aad("ctx"))
    await expect(Encryption.decryptAad(enc, OTHER_KEY, aad("ctx"))).rejects.toThrow(Encryption.AuthenticationError)
  })

  it("refuses to encrypt with an empty AAD (binding would be a no-op)", async () => {
    await expect(Encryption.encryptAad("token-value", KEY, new Uint8Array(0))).rejects.toThrow(/empty/i)
  })

  it("refuses to decrypt with an empty AAD", async () => {
    const enc = await Encryption.encryptAad("token-value", KEY, aad("ctx"))
    await expect(Encryption.decryptAad(enc, KEY, new Uint8Array(0))).rejects.toThrow(/empty/i)
  })

  it("rejects a truncated blob as an authentication failure, not a parse error", async () => {
    const enc = await Encryption.encryptAad("token-value", KEY, aad("ctx"))
    const truncated = enc.slice(0, 8)
    await expect(Encryption.decryptAad(truncated, KEY, aad("ctx"))).rejects.toThrow(Encryption.AuthenticationError)
  })

  it("rejects a flipped ciphertext bit rather than returning altered plaintext", async () => {
    const enc = await Encryption.encryptAad("token-value", KEY, aad("ctx"))
    const bytes = Uint8Array.from(atob(enc), (c) => c.charCodeAt(0))
    const tampered = Uint8Array.from(bytes)
    const last = tampered.length - 1
    tampered[last] = (tampered[last] ?? 0) ^ 0xff
    let binary = ""
    for (const byte of tampered) binary += String.fromCharCode(byte)
    await expect(Encryption.decryptAad(btoa(binary), KEY, aad("ctx"))).rejects.toThrow(Encryption.AuthenticationError)
  })

  it("enforces the same 32-character minimum key length as the v1 path", async () => {
    await expect(Encryption.encryptAad("x", "short", aad("ctx"))).rejects.toThrow(/at least 32 characters/)
  })
})
