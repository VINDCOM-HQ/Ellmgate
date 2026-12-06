import { describe, expect, it } from "bun:test"
import { correctCommonEmbeddingModelIdTypos, lookupKnownEmbeddingRates } from "./known-embedding-pricing"

describe("correctCommonEmbeddingModelIdTypos", () => {
  it("fixes test-embedding to text-embedding", () => {
    expect(correctCommonEmbeddingModelIdTypos("test-embedding-3-small")).toBe("text-embedding-3-small")
  })

  it("leaves correct ids unchanged", () => {
    expect(correctCommonEmbeddingModelIdTypos("text-embedding-3-small")).toBe("text-embedding-3-small")
  })
})

describe("lookupKnownEmbeddingRates", () => {
  it("returns known per-million rates, including for a typo id", () => {
    expect(lookupKnownEmbeddingRates("test-embedding-3-small")).toEqual({
      inputPerMillion: 0.02,
      outputPerMillion: 0,
      cacheReadPerMillion: 0,
      cacheWritePerMillion: 0,
    })
    expect(lookupKnownEmbeddingRates("Embed-V4.0")?.inputPerMillion).toBe(0.12)
  })

  it("returns null for unknown embedding ids", () => {
    expect(lookupKnownEmbeddingRates("custom-embed-xyz")).toBeNull()
  })
})
