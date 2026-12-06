import { describe, expect, it } from "bun:test"
import { uuidV7 } from "./job-id"

describe("rotation job ids", () => {
  it("mints RFC 9562 version 7 identifiers that sort by creation time", () => {
    const first = uuidV7(new Date("2026-11-28T00:00:00.000Z"))
    const second = uuidV7(new Date("2026-11-28T00:00:01.000Z"))
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(first.slice(0, 13)).toBe("01a21f73-9c00")
    expect(second > first).toBe(true)
    expect(uuidV7()).not.toBe(uuidV7())
  })
})
