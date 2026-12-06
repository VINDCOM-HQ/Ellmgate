import { describe, expect, it } from "bun:test"
import * as LlmConfigModule from "./llm-config"
import { LlmConfig, ProviderAuthTypeSchema } from "./llm-config"

describe("ProviderAuthTypeSchema", () => {
  it("accepts API keys and local runtimes", () => {
    expect(ProviderAuthTypeSchema.options).toEqual(["api_key", "local"])
  })

  it("rejects device-code sign-in", () => {
    expect(ProviderAuthTypeSchema.safeParse("device_code").success).toBe(false)
  })

  it("rejects subscription OAuth", () => {
    expect(ProviderAuthTypeSchema.safeParse("oauth").success).toBe(false)
  })
})

describe("LlmConfig.ProviderConfig", () => {
  it("rejects a provider config that asks for subscription OAuth", () => {
    expect(LlmConfig.ProviderConfig.safeParse({ authType: "oauth" }).success).toBe(false)
  })

  it("rejects a provider config that asks for device-code sign-in", () => {
    expect(LlmConfig.ProviderConfig.safeParse({ authType: "device_code" }).success).toBe(false)
  })

  it("keeps accepting an API key provider", () => {
    const parsed = LlmConfig.ProviderConfig.parse({ authType: "api_key", apiKey: "sk-test" })
    expect(parsed.authType).toBe("api_key")
  })
})

describe("retired subscription OAuth", () => {
  it("has no retired auth type helpers", () => {
    expect(Object.keys(LlmConfigModule)).not.toContain("isRetiredProviderAuthType")
    expect(Object.keys(LlmConfigModule)).not.toContain("withoutRetiredProviderAuthType")
  })
})
