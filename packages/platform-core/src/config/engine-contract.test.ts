import { describe, expect, it } from "bun:test"
import z from "zod"
import { EngineContract } from "./engine-contract"
import { ManagedConfigV2 } from "./managed-config-v2"

const FIXTURE = new URL("../../../engine-config-rs/fixtures/managed-config.v2.json", import.meta.url)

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

  it("is contract 3 since the persona harness", () => {
    expect(EngineContract.CURRENT).toBe(3)
    expect(EngineContract.isOutdated(2)).toBe(true)
  })

  it("round-trips a body that requires contract 3 and refuses one that requires 4", async () => {
    const base = z.record(z.string(), z.unknown()).parse(JSON.parse(await Bun.file(FIXTURE).text()))
    const body = { ...base, requiredEngineContract: 3 }
    const result = ManagedConfigV2.parse(body)
    expect<unknown>(result.success ? result.data : result.issues).toEqual(body)
    const newer = ManagedConfigV2.parse({ ...body, requiredEngineContract: 4 })
    expect(newer.success ? [] : newer.issues.map((issue) => issue.code)).toEqual(["engine_update_required"])
  })
})
