import { describe, expect, it } from "bun:test"
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey, isUuidV7, uuidV7 } from "./request-id.js"

describe("uuidV7", () => {
  it("produces RFC 9562 version 7 identifiers", () => {
    for (let index = 0; index < 50; index += 1) expect(isUuidV7(uuidV7())).toBe(true)
  })

  it("puts the Unix millisecond timestamp in the first 48 bits", () => {
    const id = uuidV7(0x0192f1c27a4e)
    expect(id.startsWith("0192f1c2-7a4e-7")).toBe(true)
  })

  it("orders identifiers by creation time", () => {
    expect(uuidV7(1_000) < uuidV7(2_000)).toBe(true)
  })

  it("never repeats", () => {
    const ids = new Set(Array.from({ length: 200 }, () => uuidV7(5)))
    expect(ids.size).toBe(200)
  })

  it("refuses identifiers of another version", () => {
    expect(isUuidV7(crypto.randomUUID())).toBe(false)
    expect(isUuidV7("not-a-uuid")).toBe(false)
  })
})

describe("idempotencyKey", () => {
  it("mints a fresh key the engine accepts for each user action", () => {
    const first = idempotencyKey()
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
    expect(idempotencyKey()).not.toBe(first)
    expect(IDEMPOTENCY_KEY_HEADER).toBe("Idempotency-Key")
  })
})
