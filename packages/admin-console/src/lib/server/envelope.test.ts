import { describe, it, expect } from "bun:test"
import {
  encryptWithDek,
  decryptWithDek,
  isEnvelope,
  ENVELOPE_V2_PREFIX,
  encryptWithDekAad,
  decryptWithDekAad,
  isEnvelopeV2,
} from "./envelope"

const DEK_A = "a1b2c3d4e5f6070809101112131415161718192021222324252627282930313f"
const DEK_B = "ffeeddccbbaa99887766554433221100112233445566778899aabbccddeeff00"

function aad(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

describe("envelope encryption", () => {
  it("round-trips a value under a DEK", async () => {
    const enc = await encryptWithDek({ api_key: "secret-123" }, DEK_A)
    expect(isEnvelope(enc)).toBe(true)
    expect(enc.includes("secret-123")).toBe(false)
    const dec = await decryptWithDek<{ api_key: string }>(enc, DEK_A)
    expect(dec.api_key).toBe("secret-123")
  })

  it("cannot be decrypted under a different DEK (per-tenant isolation)", async () => {
    const enc = await encryptWithDek({ api_key: "secret-123" }, DEK_A)
    await expect(decryptWithDek(enc, DEK_B)).rejects.toThrow()
  })

  it("produces distinct ciphertext each time (random IV)", async () => {
    const a = await encryptWithDek({ x: "y" }, DEK_A)
    const b = await encryptWithDek({ x: "y" }, DEK_A)
    expect(a).not.toBe(b)
  })

  it("tags envelope ciphertext distinctly from unprefixed and empty values", () => {
    expect(isEnvelope("ek1:abc")).toBe(true)
    expect(isEnvelope("abc")).toBe(false)
    expect(isEnvelope(null)).toBe(false)
    expect(isEnvelope(undefined)).toBe(false)
  })

  it("refuses a value without the envelope prefix", async () => {
    const enc = await encryptWithDek({ api_key: "secret-123" }, DEK_A)
    await expect(decryptWithDek(enc.slice("ek1:".length), DEK_A)).rejects.toThrow()
  })
})

describe("envelope v2 (AAD-bound)", () => {
  it("uses a prefix distinct from v1", () => {
    expect(ENVELOPE_V2_PREFIX).toBe("ek2:")
    expect(ENVELOPE_V2_PREFIX.startsWith("ek1:")).toBe(false)
  })

  it("round-trips a value when the AAD matches", async () => {
    const enc = await encryptWithDekAad({ token: "ghp_alice" }, DEK_A, aad("row-a"))
    expect(isEnvelopeV2(enc)).toBe(true)
    expect(enc.includes("ghp_alice")).toBe(false)
    const dec = await decryptWithDekAad<{ token: string }>(enc, DEK_A, aad("row-a"))
    expect(dec.token).toBe("ghp_alice")
  })

  it("fails authentication when the AAD differs", async () => {
    const enc = await encryptWithDekAad({ token: "ghp_alice" }, DEK_A, aad("row-a"))
    await expect(decryptWithDekAad(enc, DEK_A, aad("row-b"))).rejects.toThrow()
  })

  it("fails under a different DEK", async () => {
    const enc = await encryptWithDekAad({ token: "ghp_alice" }, DEK_A, aad("row-a"))
    await expect(decryptWithDekAad(enc, DEK_B, aad("row-a"))).rejects.toThrow()
  })

  it("produces distinct ciphertext each time (random IV)", async () => {
    const a = await encryptWithDekAad({ x: "y" }, DEK_A, aad("row-a"))
    const b = await encryptWithDekAad({ x: "y" }, DEK_A, aad("row-a"))
    expect(a).not.toBe(b)
  })
})

describe("envelope v1 / v2 discrimination", () => {
  it("decrypts v1 ciphertext through the v1 path", async () => {
    const v1 = await encryptWithDek({ api_key: "v1-value" }, DEK_A)
    expect(v1.startsWith("ek1:")).toBe(true)
    const dec = await decryptWithDek<{ api_key: string }>(v1, DEK_A)
    expect(dec.api_key).toBe("v1-value")
  })

  it("never reports a v1 blob as v2", async () => {
    const v1 = await encryptWithDek({ api_key: "v1-value" }, DEK_A)
    expect(isEnvelopeV2(v1)).toBe(false)
    expect(isEnvelopeV2("ek1:abc")).toBe(false)
    expect(isEnvelopeV2("abc")).toBe(false)
    expect(isEnvelopeV2(null)).toBe(false)
    expect(isEnvelopeV2(undefined)).toBe(false)
    expect(isEnvelopeV2("")).toBe(false)
  })

  it("never reports a v2 blob as v1", async () => {
    const v2 = await encryptWithDekAad({ token: "t" }, DEK_A, aad("row-a"))
    expect(isEnvelope(v2)).toBe(false)
    expect(isEnvelopeV2(v2)).toBe(true)
  })

  it("rejects a v1 blob where v2 is required rather than silently accepting it", async () => {
    const v1 = await encryptWithDek({ api_key: "v1-value" }, DEK_A)
    await expect(decryptWithDekAad(v1, DEK_A, aad("row-a"))).rejects.toThrow(/envelope/i)
  })

  it("rejects an untagged legacy blob where v2 is required", async () => {
    const v1 = await encryptWithDek({ api_key: "v1-value" }, DEK_A)
    const untagged = v1.slice("ek1:".length)
    await expect(decryptWithDekAad(untagged, DEK_A, aad("row-a"))).rejects.toThrow(/envelope/i)
  })

  it("rejects a v2 blob relabelled as v1 rather than returning plaintext", async () => {
    const v2 = await encryptWithDekAad({ token: "ghp_alice" }, DEK_A, aad("row-a"))
    const relabelled = "ek1:" + v2.slice(ENVELOPE_V2_PREFIX.length)
    await expect(decryptWithDek(relabelled, DEK_A)).rejects.toThrow()
  })

  it("rejects a v1 blob relabelled as v2 rather than returning plaintext", async () => {
    const v1 = await encryptWithDek({ api_key: "v1-value" }, DEK_A)
    const relabelled = ENVELOPE_V2_PREFIX + v1.slice("ek1:".length)
    await expect(decryptWithDekAad(relabelled, DEK_A, aad("row-a"))).rejects.toThrow()
  })
})
