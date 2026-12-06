import { describe, expect, it } from "bun:test"
import {
  isPricePerTokenApiEndpointSlug,
  listPricePerTokenApiEndpoints,
  parseCompareModelsForEndpoint,
  parseCompareProvidersPayload,
  PRICE_PER_TOKEN_API_ENDPOINTS,
} from "./price-per-token-endpoints"

describe("PRICE_PER_TOKEN_API_ENDPOINTS", () => {
  it("includes major marketplace endpoints from Price Per Token", () => {
    const slugs = PRICE_PER_TOKEN_API_ENDPOINTS.map((entry) => entry.slug)
    expect(slugs).toContain("amazon-bedrock")
    expect(slugs).toContain("azure")
    expect(slugs).toContain("groq")
    expect(slugs).toContain("openrouter")
    expect(slugs).toContain("together")
    expect(slugs).toContain("fireworks")
    expect(slugs).toContain("deepinfra")
  })
})

describe("isPricePerTokenApiEndpointSlug", () => {
  it("allowlists known endpoint slugs and rejects unknown values", () => {
    expect(isPricePerTokenApiEndpointSlug("amazon-bedrock")).toBe(true)
    expect(isPricePerTokenApiEndpointSlug("azure")).toBe(true)
    expect(isPricePerTokenApiEndpointSlug("bedrock")).toBe(false)
    expect(isPricePerTokenApiEndpointSlug("openai")).toBe(false)
  })
})

describe("listPricePerTokenApiEndpoints", () => {
  it("returns labeled endpoint rows", () => {
    const rows = listPricePerTokenApiEndpoints()
    expect(rows.length).toBe(PRICE_PER_TOKEN_API_ENDPOINTS.length)
    expect(rows.find((row) => row.slug === "amazon-bedrock")?.label).toBe("Amazon Bedrock")
    expect(rows.find((row) => row.slug === "azure")?.label).toBe("Azure OpenAI")
  })
})

describe("parseCompareModelsForEndpoint", () => {
  it("keeps only models with endpoint pricing", () => {
    const rows = parseCompareModelsForEndpoint([
      {
        slug: "anthropic-claude-sonnet-4",
        name: "Anthropic Claude Sonnet 4",
        pricing_input: 3,
        pricing_output: 15,
        pricing_source: "amazon-bedrock",
        context_length: 200000,
        supports_vision: true,
        supports_reasoning: true,
      },
      {
        slug: "openai-gpt-4o",
        name: "OpenAI GPT-4o",
        pricing_input: null,
        pricing_output: null,
        pricing_source: "none",
        context_length: 128000,
      },
      { slug: "" },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.slug).toBe("anthropic-claude-sonnet-4")
    expect(rows[0]?.input_per_1m).toBe(3)
    expect(rows[0]?.pricing_source).toBe("amazon-bedrock")
  })

  it("throws on non-array payloads", () => {
    expect(() => parseCompareModelsForEndpoint({ models: [] })).toThrow(
      "Price Per Token returned an unexpected endpoint catalog shape",
    )
  })
})

describe("parseCompareProvidersPayload", () => {
  it("parses host comparison rows", () => {
    const payload = parseCompareProvidersPayload({
      model: "OpenAI GPT-4o",
      slug: "openai-gpt-4o",
      providers: [
        {
          provider: "Azure",
          provider_slug: "azure",
          type: "endpoint",
          input_per_1m: 2.5,
          output_per_1m: 10,
        },
        {
          provider: "OpenAI",
          provider_slug: "openai",
          type: "endpoint",
          input_per_1m: 2.5,
          output_per_1m: 10,
          cache_read_per_1m: 1.25,
        },
      ],
    })
    expect(payload.slug).toBe("openai-gpt-4o")
    expect(payload.providers).toHaveLength(2)
    expect(payload.providers[0]?.provider_slug).toBe("azure")
  })

  it("throws on invalid payloads", () => {
    expect(() => parseCompareProvidersPayload({ providers: [] })).toThrow(
      "Price Per Token returned an unexpected provider comparison shape",
    )
  })
})

describe("pickEndpointCandidateSlugs", () => {
  it("prefers known popular slugs and spreads authors", async () => {
    const { pickEndpointCandidateSlugs } = await import("./price-per-token-endpoints")
    const catalog = [
      { slug: "ai21-jamba-1.5-large", author_name: "AI21 Labs" },
      { slug: "anthropic-claude-sonnet-4", author_name: "Anthropic" },
      { slug: "openai-gpt-4o", author_name: "OpenAI" },
      { slug: "openai-gpt-4.1", author_name: "OpenAI" },
      { slug: "google-gemini-2.5-flash", author_name: "Google" },
    ]
    const selected = pickEndpointCandidateSlugs(catalog, 10)
    expect(selected[0]).toBe("openai-gpt-4o")
    expect(selected).toContain("anthropic-claude-sonnet-4")
    expect(selected).toContain("google-gemini-2.5-flash")
  })
})
