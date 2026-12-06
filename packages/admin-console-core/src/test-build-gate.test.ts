import { afterEach, describe, expect, it } from "bun:test"
import { TEST_BUILD_GATE_GLOBAL, testBuildGateOpenedHere } from "./test-build-gate"

const prototype = Object.prototype as Record<string, unknown>

afterEach(() => {
  Reflect.deleteProperty(globalThis, TEST_BUILD_GATE_GLOBAL)
  Reflect.deleteProperty(prototype, TEST_BUILD_GATE_GLOBAL)
})

describe("testBuildGateOpenedHere", () => {
  it("is closed when nothing opened it", () => {
    expect(testBuildGateOpenedHere()).toBe(false)
  })

  it("is opened only by an own global property holding exactly true", () => {
    Reflect.set(globalThis, TEST_BUILD_GATE_GLOBAL, true)
    expect(testBuildGateOpenedHere()).toBe(true)
  })

  it("stays closed when a polluted Object.prototype carries the gate", () => {
    prototype[TEST_BUILD_GATE_GLOBAL] = true
    expect(Reflect.get(globalThis, TEST_BUILD_GATE_GLOBAL)).toBe(true)
    expect(testBuildGateOpenedHere()).toBe(false)
  })

  it("stays closed for any own value but the boolean true", () => {
    for (const value of ["true", 1, {}, [true], new Boolean(true)]) {
      Reflect.set(globalThis, TEST_BUILD_GATE_GLOBAL, value)
      expect(testBuildGateOpenedHere()).toBe(false)
    }
  })

  it("stays closed for an own accessor, which could answer differently on every read", () => {
    Object.defineProperty(globalThis, TEST_BUILD_GATE_GLOBAL, { configurable: true, get: () => true })
    expect(testBuildGateOpenedHere()).toBe(false)
  })
})
