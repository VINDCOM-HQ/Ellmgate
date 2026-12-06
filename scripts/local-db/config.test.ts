import { describe, expect, it } from "bun:test"
import { databaseTarget, parseEnvFile, sqlIdentifier, sqlLiteral } from "./config"

describe("parseEnvFile", () => {
  it("reads assignments and ignores comments, blanks and malformed lines", () => {
    const env = parseEnvFile(
      ["# comment", "", "A=1", "B = two ", 'C="quoted value"', "D='single'", "not an assignment", "E=x=y"].join("\n"),
    )
    expect(env).toEqual({ A: "1", B: "two", C: "quoted value", D: "single", E: "x=y" })
  })

  it("keeps the last value when a key repeats", () => {
    expect(parseEnvFile("A=1\nA=2")).toEqual({ A: "2" })
  })
})

describe("databaseTarget", () => {
  it("extracts the role, password and database from a connection URL", () => {
    expect(databaseTarget("DATABASE_URL", "postgresql://admin_console:s3cret@localhost:5432/admin_console")).toEqual({
      role: "admin_console",
      password: "s3cret",
      database: "admin_console",
    })
  })

  it("decodes percent-encoded passwords", () => {
    expect(databaseTarget("X", "postgres://gateway:p%40ss%3Aword@localhost/ellmgate_gateway").password).toBe(
      "p@ss:word",
    )
  })

  it("refuses a superuser as the application login", () => {
    expect(() => databaseTarget("DATABASE_URL", "postgresql://postgres:pw@localhost/admin_console")).toThrow(
      /non-superuser/,
    )
  })

  it("refuses a URL without a password or database", () => {
    expect(() => databaseTarget("X", "postgresql://admin_console@localhost/admin_console")).toThrow(/password/)
    expect(() => databaseTarget("X", "postgresql://admin_console:pw@localhost/")).toThrow(/database/)
  })

  it("refuses names that are not plain identifiers", () => {
    expect(() => databaseTarget("X", 'postgresql://bad"role:pw@localhost/db')).toThrow(/identifier/)
    expect(() => databaseTarget("X", "postgresql://role:pw@localhost/db;drop")).toThrow(/identifier/)
  })

  it("refuses a missing or malformed URL", () => {
    expect(() => databaseTarget("DATABASE_URL", undefined)).toThrow(/DATABASE_URL/)
    expect(() => databaseTarget("DATABASE_URL", "not a url")).toThrow(/DATABASE_URL/)
  })
})

describe("sql quoting", () => {
  it("quotes identifiers only when they are plain", () => {
    expect(sqlIdentifier("admin_console")).toBe('"admin_console"')
    expect(() => sqlIdentifier('x"; drop table y; --')).toThrow(/identifier/)
  })

  it("escapes literals", () => {
    expect(sqlLiteral("it's")).toBe("'it''s'")
  })
})
