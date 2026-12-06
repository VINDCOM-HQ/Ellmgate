import { describe, expect, it } from "bun:test"
import { pickTenantProviderCredential } from "./provider-credential-select"

describe("pickTenantProviderCredential", () => {
  it("returns the first row that holds an API key", () => {
    expect(pickTenantProviderCredential("openai", [{}, { apiKey: "sk-test", baseURL: "https://b" }])).toEqual({
      apiKey: "sk-test",
      baseUrl: "https://b",
    })
  })

  it("returns null when no row holds an API key", () => {
    expect(pickTenantProviderCredential("anthropic", [{}, { apiKey: "" }])).toBeNull()
  })

  it("defaults the Bedrock region and keeps the API version", () => {
    expect(pickTenantProviderCredential("amazon-bedrock", [{ apiKey: "k" }])).toEqual({
      apiKey: "k",
      baseUrl: "us-east-1",
    })
    expect(pickTenantProviderCredential("azure", [{ apiKey: "k", apiVersion: "2024-10-21" }])).toEqual({
      apiKey: "k",
      apiVersion: "2024-10-21",
    })
  })
})
