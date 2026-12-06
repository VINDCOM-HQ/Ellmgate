import { describe, expect, test } from "bun:test"
import { isDeadlock, postgresCode, uniqueViolation } from "./pg-errors"

describe("uniqueViolation", () => {
  test("finds the constraint name on the error or its causes", () => {
    expect(uniqueViolation({ code: "23505", constraint_name: "a_idx" })).toEqual({ constraint: "a_idx" })
    expect(uniqueViolation({ cause: { code: "23505", constraint: "b_idx" } })).toEqual({ constraint: "b_idx" })
    expect(uniqueViolation({ code: "23505" })).toEqual({ constraint: null })
    expect(uniqueViolation({ code: "23514" })).toBeNull()
    expect(uniqueViolation(null)).toBeNull()
  })
})

describe("postgresCode and isDeadlock", () => {
  test("read the SQLSTATE through wrapper causes and recognise a deadlock", () => {
    expect(postgresCode({ cause: { cause: { code: "40P01" } } })).toBe("40P01")
    expect(postgresCode({ code: "ECONNRESET" })).toBeNull()
    expect(postgresCode(new Error("plain"))).toBeNull()
    expect(isDeadlock({ cause: { code: "40P01" } })).toBe(true)
    expect(isDeadlock({ code: "23505" })).toBe(false)
  })
})
