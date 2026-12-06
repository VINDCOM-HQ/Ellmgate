import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { dataOf, listOf, pageOf } from "./envelope"

describe("gateway native envelopes", () => {
  it("reads a resource only inside data", () => {
    expect(dataOf(z.string()).parse({ data: "x" }).data).toBe("x")
    expect(dataOf(z.string()).safeParse("x").success).toBe(false)
  })

  it("reads a whole collection as an array inside data", () => {
    expect(listOf(z.number()).parse({ data: [1, 2] }).data).toEqual([1, 2])
    expect(listOf(z.number()).safeParse([1, 2]).success).toBe(false)
  })

  it("reads a page with its next cursor and refuses a page without one", () => {
    expect(pageOf(z.number()).parse({ data: [1], nextCursor: "abc" }).nextCursor).toBe("abc")
    expect(pageOf(z.number()).parse({ data: [], nextCursor: null }).nextCursor).toBeNull()
    expect(pageOf(z.number()).safeParse({ data: [] }).success).toBe(false)
    expect(pageOf(z.number()).safeParse({ data: [], nextCursor: "" }).success).toBe(false)
  })
})
