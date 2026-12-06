import { describe, expect, it } from "bun:test"
import { MemoryConfig } from "../src/schemas/memory-config"

describe("MemoryConfig.tightensGatewayRetention", () => {
  it("flags turning retention on", () => {
    expect(MemoryConfig.tightensGatewayRetention(null, 30)).toBe(true)
  })

  it("flags shortening retention", () => {
    expect(MemoryConfig.tightensGatewayRetention(90, 30)).toBe(true)
  })

  it("does not flag keeping, lengthening or turning retention off", () => {
    expect(MemoryConfig.tightensGatewayRetention(30, 30)).toBe(false)
    expect(MemoryConfig.tightensGatewayRetention(30, 90)).toBe(false)
    expect(MemoryConfig.tightensGatewayRetention(30, null)).toBe(false)
    expect(MemoryConfig.tightensGatewayRetention(null, null)).toBe(false)
  })
})

describe("MemoryConfig.CONTEXT_GOVERNANCE_KEYS", () => {
  it("lists only settings the schema knows", () => {
    for (const key of MemoryConfig.CONTEXT_GOVERNANCE_KEYS) expect(key in MemoryConfig.DEFAULTS).toBe(true)
  })
})
