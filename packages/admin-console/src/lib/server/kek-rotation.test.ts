import { describe, it, expect } from "bun:test"
import { rewrapDek } from "./kek-rotation"
import { Encryption } from "@vindcom/platform-core/security/encryption"

const OLD_KEK = "old-kek-old-kek-old-kek-old-kek-1234567890"
const NEW_KEK = "new-kek-new-kek-new-kek-new-kek-0987654321"

describe("rewrapDek (KEK rotation)", () => {
  it("re-wraps a DEK from the old KEK to the new KEK, preserving the DEK", async () => {
    const dekHex = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
    const wrappedOld = await Encryption.encrypt(dekHex, OLD_KEK)
    const wrappedNew = await rewrapDek(wrappedOld, OLD_KEK, NEW_KEK)

    expect(await Encryption.decrypt(wrappedNew, NEW_KEK)).toBe(dekHex)
    await expect(Encryption.decrypt(wrappedNew, OLD_KEK)).rejects.toThrow()
  })

  it("fails when the old KEK does not match (so rotation can detect already-rotated rows)", async () => {
    const wrappedNew = await Encryption.encrypt("deadbeef", NEW_KEK)
    await expect(rewrapDek(wrappedNew, OLD_KEK, NEW_KEK)).rejects.toThrow()
  })
})
