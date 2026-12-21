import { describe, expect, it } from "bun:test"
import { ConsoleContract } from "./console-contract"

describe("ConsoleContract", () => {
  it("is at contract 2, which accepts the harness audit actions", () => {
    expect(ConsoleContract.CURRENT).toBe(2)
  })

  it("advertises the current contract in one response header", () => {
    expect(ConsoleContract.header()).toEqual({ "x-ellmgate-console-contract": "2" })
  })

  it("reads an advertised contract and ignores anything else", () => {
    expect(ConsoleContract.fromHeader("1")).toBe(1)
    expect(ConsoleContract.fromHeader(" 3 ")).toBe(3)
    expect(ConsoleContract.fromHeader(undefined)).toBeUndefined()
    expect(ConsoleContract.fromHeader(null)).toBeUndefined()
    expect(ConsoleContract.fromHeader("")).toBeUndefined()
    expect(ConsoleContract.fromHeader("0")).toBeUndefined()
    expect(ConsoleContract.fromHeader("two")).toBeUndefined()
    expect(ConsoleContract.fromHeader("10001")).toBeUndefined()
  })

  it("lets a client tell that the console is older than it needs", () => {
    expect(ConsoleContract.consoleIsOlder(undefined, 1)).toBe(true)
    expect(ConsoleContract.consoleIsOlder(1, 2)).toBe(true)
    expect(ConsoleContract.consoleIsOlder(1, 1)).toBe(false)
    expect(ConsoleContract.consoleIsOlder(2, 1)).toBe(false)
  })
})
