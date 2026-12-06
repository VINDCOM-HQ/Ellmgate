import { describe, expect, it } from "bun:test"
import z from "zod"
import { Page } from "./page"

describe("Page", () => {
  const Query = z.strictObject({ ...Page.queryShape({ defaultLimit: 50, maxLimit: 200 }) })

  it("defaults the limit and leaves the cursor out", () => {
    expect(Query.parse({})).toEqual({ limit: 50 })
  })

  it("coerces a numeric limit from the query string", () => {
    expect(Query.parse({ limit: "10", cursor: "abc_-9" })).toEqual({ limit: 10, cursor: "abc_-9" })
  })

  it.each([["0"], ["201"], ["1.5"], ["ten"], ["1e2"], [" 10"]])("refuses limit %p", (limit) => {
    expect(Query.safeParse({ limit }).success).toBe(false)
  })

  it.each([["has space"], ["a+b"], ["x".repeat(513)], [""]])("refuses cursor %p", (cursor) => {
    expect(Query.safeParse({ cursor }).success).toBe(false)
  })

  it("refuses offset paging", () => {
    expect(Query.safeParse({ offset: "10" }).success).toBe(false)
  })

  it("describes a list body with a nullable next cursor", () => {
    const List = Page.list(z.strictObject({ id: z.string() }))
    expect(List.parse({ data: [{ id: "a" }], nextCursor: null })).toEqual({ data: [{ id: "a" }], nextCursor: null })
    expect(List.safeParse({ data: [] }).success).toBe(false)
  })
})
