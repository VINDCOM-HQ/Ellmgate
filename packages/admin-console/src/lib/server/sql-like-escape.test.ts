import { describe, expect, test } from "bun:test"
import { escapeIlikePattern } from "./sql-like-escape"

describe("escapeIlikePattern", () => {
  test("escapes ILIKE wildcards and backslashes", () => {
    expect(escapeIlikePattern("100%_done")).toBe("100\\%\\_done")
    expect(escapeIlikePattern("a\\b")).toBe("a\\\\b")
  })
})
