import { describe, expect, it } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { subjectMatcher } from "./subject-matcher"

const dialect = new PgDialect()
const CONSOLE_USER = "e0000000-0000-4000-8000-0000000000c1"

function compiled(matcher: SQL | null): { sql: string; params: unknown[] } {
  if (!matcher) throw new Error("no matcher")
  return dialect.sqlToQuery(matcher)
}

describe("subjectMatcher", () => {
  it("matches a console-issued subject on the console user id only", () => {
    const query = compiled(subjectMatcher(CONSOLE_USER, "console"))
    expect(query.sql).toBe('"user"."id" = $1')
    expect(query.params).toEqual([CONSOLE_USER])
  })

  it("matches an Entra subject on the Entra object id only, even when it is shaped like a console id", () => {
    const query = compiled(subjectMatcher(CONSOLE_USER, "entra"))
    expect(query.sql).toBe('"user"."entra_object_id" = $1')
    expect(query.params).toEqual([CONSOLE_USER])
  })

  it("matches any other identity provider subject on the IdP user id only, even when it is shaped like a console id", () => {
    const query = compiled(subjectMatcher(CONSOLE_USER, "idp"))
    expect(query.sql).toBe('"user"."idp_user_id" = $1')
    expect(query.params).toEqual([CONSOLE_USER])
  })

  it("matches nothing for a console subject that is not a UUID", () => {
    expect(subjectMatcher("local:owner@example.com", "console")).toBeNull()
  })
})
