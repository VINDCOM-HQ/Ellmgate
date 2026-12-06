import { describe, expect, it } from "bun:test"
import { isSqlDirective, sqlCommentSpans } from "./sql-lexer"

describe("sqlCommentSpans", () => {
  it("finds line and nested block comments", () => {
    const sql = "-- header\nCREATE TABLE a (id int); /* a /* b */ c */\n"
    expect(sqlCommentSpans(sql).map((span) => span.text)).toEqual(["-- header", "/* a /* b */ c */"])
  })

  it("ignores markers in strings, quoted identifiers and dollar quotes", () => {
    const sql = "SELECT '-- no', \"a--b\", $fn$ /* no */ $fn$, 'it''s -- still';\n"
    expect(sqlCommentSpans(sql)).toEqual([])
  })

  it("treats the Drizzle breakpoint as a directive", () => {
    const [span] = sqlCommentSpans("CREATE TABLE a (id int);\n--> statement-breakpoint\n")
    expect(span?.text).toBe("--> statement-breakpoint")
    expect(isSqlDirective(span?.text ?? "")).toBe(true)
    expect(isSqlDirective("-- note")).toBe(false)
  })
})
