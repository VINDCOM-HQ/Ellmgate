import { describe, expect, it } from "bun:test"
import * as ProviderAuth from "./provider-auth"

const { mergeProviderConfigUpdate, modelsWithUsableCredentials, providerCanCallModel, providerHasUsableCredential } =
  ProviderAuth

describe("providerHasUsableCredential", () => {
  it("treats an API key as a usable credential", () => {
    expect(providerHasUsableCredential({ apiKey: "sk-test" })).toBe(true)
  })

  it("treats an authenticated local runtime as usable", () => {
    expect(providerHasUsableCredential({ authType: "local" })).toBe(true)
  })

  it("treats an empty config or empty key as not configured", () => {
    expect(providerHasUsableCredential({})).toBe(false)
    expect(providerHasUsableCredential({ apiKey: "" })).toBe(false)
  })
})

describe("providerCanCallModel", () => {
  it("allows a provider with an API key or a base URL", () => {
    expect(providerCanCallModel({ apiKey: "sk-test" })).toBe(true)
    expect(providerCanCallModel({ baseURL: "http://10.0.0.5:11434" })).toBe(true)
    expect(providerCanCallModel({ baseUrl: "http://10.0.0.5:11434" })).toBe(true)
  })

  it("refuses a provider with no credential", () => {
    expect(providerCanCallModel({})).toBe(false)
  })
})

describe("modelsWithUsableCredentials", () => {
  const row = (id: string, providerId: string, providerConfig: Record<string, unknown>, enabled = true) => ({
    id,
    providerId,
    enabled,
    providerConfig,
  })

  it("offers a model whose sibling under the same provider holds the key", () => {
    const rows = [row("a", "openai", { apiKey: "sk" }), row("b", "openai", {})]
    expect(modelsWithUsableCredentials(rows, (r) => r.providerConfig).map((r) => r.id)).toEqual(["a", "b"])
  })

  it("skips disabled models and honours a custom credential rule", () => {
    const rows = [row("off", "openai", { apiKey: "sk" }, false), row("local", "ollama", { authType: "local" })]
    const onlyKeys = (config: Record<string, unknown>) => typeof config.apiKey === "string"
    expect(modelsWithUsableCredentials(rows, (r) => r.providerConfig, onlyKeys)).toEqual([])
  })
})

describe("mergeProviderConfigUpdate", () => {
  it("keeps an ordinary stored key when an edit does not resend it", () => {
    expect(mergeProviderConfigUpdate({ apiKey: "sk-old", baseURL: "https://a" }, { baseURL: "https://b" })).toEqual({
      apiKey: "sk-old",
      baseURL: "https://b",
    })
  })
})

describe("retired subscription OAuth", () => {
  it("has no special handling left in the provider auth helpers", () => {
    expect(Object.keys(ProviderAuth).sort()).toEqual([
      "mergeProviderConfigUpdate",
      "modelsWithUsableCredentials",
      "providerCanCallModel",
      "providerHasUsableCredential",
    ])
  })

  it("treats an unknown auth type as an ordinary config that needs a key", () => {
    expect(providerHasUsableCredential({ authType: "oauth" })).toBe(false)
    expect(providerHasUsableCredential({ authType: "oauth", apiKey: "sk" })).toBe(true)
  })
})
