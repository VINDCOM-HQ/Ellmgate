import { describe, expect, it } from "bun:test"
import {
  decryptWithDek,
  decryptWithDekAad,
  encryptWithDek,
  encryptWithDekAad,
  envelopeKeyVersion,
  envelopeLabelPatterns,
  isEnvelope,
  isEnvelopeV2,
  LEGACY_KEY_VERSION,
  MAX_KEY_VERSION,
  parseEnvelope,
} from "./envelope"

const DEK_A = "a1b2c3d4e5f6070809101112131415161718192021222324252627282930313f"
const DEK_B = "ffeeddccbbaa99887766554433221100112233445566778899aabbccddeeff00"
const AAD = new TextEncoder().encode("row-a")

describe("envelope key version label", () => {
  it("reads every envelope written before key versions as version 1", async () => {
    const v1 = await encryptWithDek({ a: "b" }, DEK_A)
    const v2 = await encryptWithDekAad({ a: "b" }, DEK_A, AAD)
    expect(LEGACY_KEY_VERSION).toBe(1)
    expect(envelopeKeyVersion(v1)).toBe(1)
    expect(envelopeKeyVersion(v2)).toBe(1)
    expect(v1).not.toMatch(/^ek1:k[0-9]+:/)
    expect(parseEnvelope(v1)).toMatchObject({ format: "ek1", keyVersion: 1 })
    expect(parseEnvelope(v2)).toMatchObject({ format: "ek2", keyVersion: 1 })
  })

  it("labels a later key version after the prefix and round-trips it", async () => {
    const sealed = await encryptWithDek({ api_key: "secret-123" }, DEK_B, 3)
    expect(sealed.startsWith("ek1:k3:")).toBe(true)
    expect(isEnvelope(sealed)).toBe(true)
    expect(envelopeKeyVersion(sealed)).toBe(3)
    expect(await decryptWithDek<{ api_key: string }>(sealed, DEK_B)).toEqual({ api_key: "secret-123" })
    await expect(decryptWithDek(sealed, DEK_A)).rejects.toThrow()
  })

  it("labels an AAD-bound envelope and keeps the same AAD binding across versions", async () => {
    const sealed = await encryptWithDekAad({ token: "t" }, DEK_B, AAD, 2)
    expect(sealed.startsWith("ek2:k2:")).toBe(true)
    expect(isEnvelopeV2(sealed)).toBe(true)
    expect(await decryptWithDekAad<{ token: string }>(sealed, DEK_B, AAD)).toEqual({ token: "t" })
    await expect(decryptWithDekAad(sealed, DEK_B, new TextEncoder().encode("row-b"))).rejects.toThrow()
  })

  it("never writes a label for version 1, so the format is unchanged until the first rotation", async () => {
    const sealed = await encryptWithDek({ a: "b" }, DEK_A, 1)
    expect(sealed.startsWith("ek1:k1:")).toBe(false)
    expect(envelopeKeyVersion(sealed)).toBe(1)
  })

  it.each([
    ["an explicit version 1 label", "ek1:k1:abcd"],
    ["a zero version", "ek1:k0:abcd"],
    ["a leading zero", "ek2:k02:abcd"],
    ["a version above the maximum", `ek1:k${MAX_KEY_VERSION + 1}:abcd`],
    ["no envelope prefix", "abcd"],
    ["an empty body", "ek1:k2:"],
  ])("refuses %s", (_label, ciphertext) => {
    expect(parseEnvelope(ciphertext)).toBeNull()
    expect(() => envelopeKeyVersion(ciphertext)).toThrow()
  })

  it("refuses to seal under an invalid key version", async () => {
    await expect(encryptWithDek({ a: "b" }, DEK_A, 0)).rejects.toThrow()
    await expect(encryptWithDekAad({ a: "b" }, DEK_A, AAD, MAX_KEY_VERSION + 1)).rejects.toThrow()
  })

  it("decrypts a labelled ciphertext only through the matching prefix path", async () => {
    const sealed = await encryptWithDek({ a: "b" }, DEK_A, 2)
    await expect(decryptWithDekAad(sealed, DEK_A, AAD)).rejects.toThrow()
  })

  it("gives the SQL patterns that match ciphertext already under a key version", () => {
    expect(envelopeLabelPatterns(4)).toEqual(["ek1:k4:%", "ek2:k4:%"])
    expect(() => envelopeLabelPatterns(1)).toThrow()
  })
})
