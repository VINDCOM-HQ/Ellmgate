import { describe, expect, it } from "bun:test"
import { asRecord, numberField, ownField, stringField } from "./wire-record"

describe("wire record", () => {
  it("accepts plain objects and rejects arrays, null and primitives", () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 })
    expect(asRecord([])).toBeUndefined()
    expect(asRecord(null)).toBeUndefined()
    expect(asRecord("text")).toBeUndefined()
  })

  it("reads only own data properties, never the prototype chain", () => {
    const record = { name: "server" }
    expect(ownField(record, "name")).toBe("server")
    expect(ownField(record, "constructor")).toBeUndefined()
    expect(ownField(record, "toString")).toBeUndefined()
    expect(ownField(record, "__proto__")).toBeUndefined()
  })

  it("does not invoke accessors on wire data", () => {
    let invoked = false
    const record = Object.defineProperty({}, "code", {
      enumerable: true,
      get: () => {
        invoked = true
        return "mcp_policy_stale"
      },
    })
    expect(stringField(record, "code")).toBe("")
    expect(invoked).toBe(false)
  })

  it("trims strings and defaults non-strings to empty", () => {
    expect(stringField({ code: "  x  " }, "code")).toBe("x")
    expect(stringField({ code: 3 }, "code")).toBe("")
  })

  it("floors non-negative finite numbers and defaults everything else to zero", () => {
    expect(numberField({ n: 4.7 }, "n")).toBe(4)
    expect(numberField({ n: -1 }, "n")).toBe(0)
    expect(numberField({ n: Number.POSITIVE_INFINITY }, "n")).toBe(0)
    expect(numberField({ n: "5" }, "n")).toBe(0)
  })
})
