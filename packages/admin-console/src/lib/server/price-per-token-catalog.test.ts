import { describe, expect, it } from "bun:test"
import {
  isPricePerTokenBenchmarkKey,
  parsePricePerTokenBenchmarks,
  parsePricePerTokenCatalogModels,
  PRICE_PER_TOKEN_CATALOG_MAX_LIMIT,
} from "./price-per-token-catalog"

describe("parsePricePerTokenCatalogModels", () => {
  it("parses valid catalog rows and skips invalid entries", () => {
    const models = parsePricePerTokenCatalogModels([
      {
        slug: "openai-gpt-4o",
        author_name: "OpenAI",
        model_name: "GPT-4o",
        context_length: 128000,
        supports_vision: true,
        supports_reasoning: false,
        input_per_1m: 2.5,
        output_per_1m: 10,
      },
      { slug: "" },
      { not: "a model" },
    ])
    expect(models).toHaveLength(1)
    expect(models[0]?.slug).toBe("openai-gpt-4o")
    expect(models[0]?.input_per_1m).toBe(2.5)
  })

  it("throws on non-array payloads", () => {
    expect(() => parsePricePerTokenCatalogModels({ models: [] })).toThrow(
      "Price Per Token returned an unexpected catalog shape",
    )
  })
})

describe("parsePricePerTokenBenchmarks", () => {
  it("parses benchmark rankings", () => {
    const payload = parsePricePerTokenBenchmarks({
      benchmark: { key: "coding", name: "Coding (Composite)", description: "Composite coding score" },
      available_benchmarks: {
        coding: { name: "Coding (Composite)" },
        intelligence: { name: "Intelligence (Composite)" },
      },
      results: [
        {
          slug: "anthropic-claude-opus-4.8",
          author_name: "Anthropic",
          model_name: "Claude Opus 4.8",
          benchmark_coding: 74.3,
          benchmark_intelligence: 55.7,
        },
      ],
    })
    expect(payload.benchmark.key).toBe("coding")
    expect(payload.results).toHaveLength(1)
    expect(payload.availableBenchmarks.coding?.name).toBe("Coding (Composite)")
  })

  it("throws on invalid payloads", () => {
    expect(() => parsePricePerTokenBenchmarks({ results: [] })).toThrow(
      "Price Per Token returned an unexpected benchmarks shape",
    )
  })
})

describe("isPricePerTokenBenchmarkKey", () => {
  it("allowlists known benchmark keys", () => {
    expect(isPricePerTokenBenchmarkKey("intelligence")).toBe(true)
    expect(isPricePerTokenBenchmarkKey("coding")).toBe(true)
    expect(isPricePerTokenBenchmarkKey("unknown")).toBe(false)
  })
})

describe("PRICE_PER_TOKEN_CATALOG_MAX_LIMIT", () => {
  it("is high enough to include later alphabetical authors such as OpenAI", () => {
    expect(PRICE_PER_TOKEN_CATALOG_MAX_LIMIT).toBeGreaterThanOrEqual(1000)
  })
})
