import { describe, expect, it } from "bun:test"
import { ConsoleContract } from "./console-contract"

describe("ConsoleContract", () => {
  it("starts at contract 1", () => {
    expect(ConsoleContract.CURRENT).toBe(1)
  })

  it("advertises the current contract in one response header", () => {
    expect(ConsoleContract.header()).toEqual({ "x-ellmgate-console-contract": "1" })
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
