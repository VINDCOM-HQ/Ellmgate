import { describe, expect, it } from "bun:test"
import { EngineContract } from "./engine-contract"
import { ManagedConfigV2 } from "./managed-config-v2"

describe("EngineContract", () => {
  it("reads the contract an engine reports on a config request", () => {
    expect(EngineContract.fromHeader("1")).toBe(1)
    expect(EngineContract.fromHeader(" 2 ")).toBe(2)
    expect(EngineContract.fromHeader(undefined)).toBeUndefined()
    expect(EngineContract.fromHeader("")).toBeUndefined()
    expect(EngineContract.fromHeader("one")).toBeUndefined()
    expect(EngineContract.fromHeader("-1")).toBeUndefined()
  })

  it("flags an engine that reports no contract or an older one as outdated", () => {
    expect(EngineContract.isOutdated(undefined)).toBe(true)
    expect(EngineContract.isOutdated(EngineContract.CURRENT - 1)).toBe(true)
    expect(EngineContract.isOutdated(EngineContract.CURRENT)).toBe(false)
  })

  it("is the contract the managed config requires and accepts", () => {
    expect(ManagedConfigV2.ENGINE_CONTRACT).toBe(EngineContract.CURRENT)
  })
})
