import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { decodePageCursor, keysetPage, pageResponse, paginate } from "./paginate"

type Row = { readonly id: string; readonly name: string; readonly at: number }

const rows: Row[] = [
  { id: "c", name: "carol", at: 3 },
  { id: "a", name: "alice", at: 1 },
  { id: "b", name: "bob", at: 2 },
  { id: "d", name: "bob", at: 4 },
]
const byName = { kind: "users", key: (row: Row) => [row.name, row.id] as const }

describe("paginate", () => {
  it("orders by key and returns a cursor only when more items follow", () => {
    const first = paginate(rows, { limit: 2 }, byName)
    expect(first.data.map((row) => row.id)).toEqual(["a", "b"])
    expect(first.nextCursor).toEqual(expect.any(String))
    const second = paginate(rows, { limit: 2, cursor: first.nextCursor! }, byName)
    expect(second.data.map((row) => row.id)).toEqual(["d", "c"])
    expect(second.nextCursor).toBeNull()
  })

  it("never advertises a cursor on a single page", () => {
    expect(paginate(rows, { limit: 10 }, byName).nextCursor).toBeNull()
  })

  it("resumes after a removed item without skipping or repeating", () => {
    const first = paginate(rows, { limit: 1 }, byName)
    const remaining = rows.filter((row) => row.id !== "a")
    expect(paginate(remaining, { limit: 10, cursor: first.nextCursor! }, byName).data.map((row) => row.id)).toEqual([
      "b",
      "d",
      "c",
    ])
  })

  it("orders numeric keys numerically", () => {
    const newest = { kind: "events", key: (row: Row) => [-row.at, row.id] as const }
    expect(paginate(rows, { limit: 4 }, newest).data.map((row) => row.at)).toEqual([4, 3, 2, 1])
  })

  it("refuses a cursor minted for another list", () => {
    const cursor = paginate(rows, { limit: 1 }, byName).nextCursor!
    expect(() => paginate(rows, { limit: 1, cursor }, { ...byName, kind: "agents" })).toThrow(ApiError)
  })

  it.each([["bm90LWpzb24"], ["eyJ2IjoyfQ"], ["!!"]])("refuses a malformed cursor %s with 400", (cursor) => {
    try {
      decodePageCursor(cursor, "users")
      throw new Error("expected a refusal")
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(400)
      expect((error as ApiError).code).toBe("invalid_cursor")
    }
  })
})

describe("keysetPage", () => {
  it("trims the look-ahead row and points the cursor at the last row returned", () => {
    const fetched = [rows[1]!, rows[2]!, rows[0]!]
    const page = keysetPage(fetched, 2, byName)
    expect(page.data.map((row) => row.id)).toEqual(["a", "b"])
    expect(decodePageCursor(page.nextCursor!, "users")).toEqual(["bob", "b"])
    expect(keysetPage(fetched, 3, byName).nextCursor).toBeNull()
  })
})

describe("pageResponse", () => {
  it("answers the house list envelope with no-store", async () => {
    const response = pageResponse({ data: [1], nextCursor: null })
    expect(await response.json()).toEqual({ data: [1], nextCursor: null })
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
})
