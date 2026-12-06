import { describe, expect, it } from "bun:test"
import { EMBEDDING_ADMIN_PROVIDERS, readProviderBaseUrl } from "./embedding-model-utils"

describe("embedding model utils", () => {
  it("lists the embedding-capable admin providers", () => {
    expect(EMBEDDING_ADMIN_PROVIDERS).toEqual(["openai", "azure", "cohere", "ollama", "openai-compatible"])
  })

  it("reads the provider base URL from either spelling", () => {
    expect(readProviderBaseUrl({ baseURL: "https://a.example" })).toBe("https://a.example")
    expect(readProviderBaseUrl({ baseUrl: "https://b.example" })).toBe("https://b.example")
    expect(readProviderBaseUrl({ baseURL: "https://a.example", baseUrl: "https://b.example" })).toBe(
      "https://a.example",
    )
  })

  it("returns undefined for a missing, empty or non-string base URL", () => {
    expect(readProviderBaseUrl({})).toBeUndefined()
    expect(readProviderBaseUrl({ baseURL: "" })).toBeUndefined()
    expect(readProviderBaseUrl({ baseUrl: 42 })).toBeUndefined()
  })
})
