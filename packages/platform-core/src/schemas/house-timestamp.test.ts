import { describe, expect, it } from "bun:test"
import z from "zod"
import { HouseTimestamp } from "./house-timestamp"
import { numericTimestampFields } from "../testing/timestamp-contract"

describe("HouseTimestamp", () => {
  it("accepts RFC 3339 UTC strings with or without fractional seconds", () => {
    expect(HouseTimestamp.Schema.safeParse("2026-11-17T01:30:00Z").success).toBe(true)
    expect(HouseTimestamp.Schema.safeParse("2026-11-17T01:30:00.250Z").success).toBe(true)
  })

  it("refuses epoch numbers, offsets, dates and free text", () => {
    for (const value of [1_794_101_400_000, "1794101400000", "2026-11-17T11:30:00+10:00", "2026-11-17", "soon"]) {
      expect(HouseTimestamp.Schema.safeParse(value).success).toBe(false)
    }
  })

  it("writes a Date or epoch milliseconds as an RFC 3339 UTC string", () => {
    const millis = Date.UTC(2026, 10, 17, 1, 30)
    expect(HouseTimestamp.of(millis)).toBe("2026-11-17T01:30:00.000Z")
    expect(HouseTimestamp.of(new Date(millis))).toBe("2026-11-17T01:30:00.000Z")
  })

  it("normalises any parseable instant to UTC and leaves other values alone", () => {
    expect(HouseTimestamp.normalise("2026-11-17 11:30:00+10")).toBe("2026-11-17T01:30:00.000Z")
    expect(HouseTimestamp.normalise(new Date(Date.UTC(2026, 10, 17)))).toBe("2026-11-17T00:00:00.000Z")
    expect(HouseTimestamp.normalise(null)).toBeNull()
    expect(HouseTimestamp.normalise("not a time")).toBe("not a time")
  })

  it("reads a timestamp back as epoch milliseconds", () => {
    expect(HouseTimestamp.millis("2026-11-17T01:30:00.250Z")).toBe(Date.UTC(2026, 10, 17, 1, 30, 0, 250))
  })
})

describe("numericTimestampFields", () => {
  it("names every timestamp property that admits an epoch number", () => {
    const schema = z.object({
      createdAt: z.number(),
      updatedAt: HouseTimestamp.Schema,
      archivedAt: HouseTimestamp.Schema.nullable(),
      expiresAt: z.union([HouseTimestamp.Schema, z.number()]),
      nested: z.array(z.object({ blockedUntil: z.number().int().nullable(), compactingSince: z.string() })),
      durationMs: z.number(),
    })
    expect(numericTimestampFields(z.toJSONSchema(schema), "Sample")).toEqual([
      "Sample.createdAt",
      "Sample.expiresAt",
      "Sample/properties/nested/items.blockedUntil",
    ])
  })
})
