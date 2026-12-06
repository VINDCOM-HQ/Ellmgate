import { beforeEach, describe, expect, it, mock } from "bun:test"

let configRows: Array<{ pricing: unknown }> = []
let catalog: Record<string, { models: Record<string, { cost?: Record<string, number> }> }> = {}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => configRows,
        }),
      }),
    }),
  }),
}))

mock.module("#lib/server/models-dev.ts", () => ({
  getModelsDevData: async () => catalog,
  findModelInfo: (data: typeof catalog, providerId: string, modelId: string) =>
    data[providerId]?.models[modelId] ?? null,
}))

const {
  adminOverrideRates,
  catalogueRatesFrom,
  resolveRatesFromCatalogue,
  resolvePricingRates,
  resolveUsageCostMicroCents,
  resolveMessageCostMicroCents,
  valueUsage,
} = await import("./usage-pricing")

const TENANT = "a0000000-0000-4000-8000-000000000001"

describe("adminOverrideRates", () => {
  it("reads the per-million keys the admin console stores", () => {
    expect(adminOverrideRates({ inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3 })).toEqual({
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3,
    })
  })

  it("falls back to the catalog cache rate, then the input rate", () => {
    const catalog = {
      inputPerMillion: 9,
      outputPerMillion: 9,
      cacheReadPerMillion: 0.5,
      cacheWritePerMillion: undefined,
    }
    expect(adminOverrideRates({ inputPerMillion: 4, outputPerMillion: 8 }, catalog)).toEqual({
      inputPerMillion: 4,
      outputPerMillion: 8,
      cacheReadPerMillion: 0.5,
      cacheWritePerMillion: 4,
    })
  })

  it("still reads legacy input/output keys", () => {
    expect(adminOverrideRates({ input: 2, output: 8 })?.inputPerMillion).toBe(2)
  })

  it("treats empty or malformed pricing as no override", () => {
    expect(adminOverrideRates({})).toBeNull()
    expect(adminOverrideRates(null)).toBeNull()
    expect(adminOverrideRates({ inputPerMillion: -1, outputPerMillion: "x" })).toBeNull()
    expect(adminOverrideRates({ inputPerMillion: 2 })).toBeNull()
  })
})

describe("usage valuation", () => {
  it("does not persist an unsafe monetary integer as measured spend", () => {
    const rates = {
      inputPerMillion: Number.MAX_VALUE,
      outputPerMillion: 1,
      cacheReadPerMillion: 1,
      cacheWritePerMillion: 1,
    }
    expect(valueUsage(rates, "admin_override", { inputTokens: 100, outputTokens: 1 })).toMatchObject({
      pricingStatus: "unpriced",
      costMicroCents: 0,
    })
  })
  it("distinguishes unpriced usage from an explicitly free model", () => {
    expect(valueUsage(null, "none", { inputTokens: 100, outputTokens: 20 })).toMatchObject({
      costMicroCents: 0,
      pricingStatus: "unpriced",
      pricingSource: "none",
      currency: "USD",
    })
    expect(
      valueUsage(
        { inputPerMillion: 0, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 },
        "admin_override",
        { inputTokens: 100, outputTokens: 20 },
      ),
    ).toMatchObject({ pricingStatus: "free", costMicroCents: 0 })
  })

  it("captures the exact rates used and includes separately reported cache writes", () => {
    const rates = { inputPerMillion: 2, outputPerMillion: 4, cacheReadPerMillion: 1, cacheWritePerMillion: 3 }
    expect(
      valueUsage(rates, "models_dev", {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 10,
        cacheWriteTokens: 30,
      }),
    ).toEqual({
      costMicroCents: 36000,
      pricingStatus: "priced",
      pricingSource: "models_dev",
      pricingRates: rates,
      currency: "USD",
    })
  })
})

describe("resolvePricingRates", () => {
  beforeEach(() => {
    configRows = []
    catalog = { anthropic: { models: { "claude-x": { cost: { input: 3, output: 15, cache_read: 0.3 } } } } }
  })

  it("prefers the admin override and fills a missing cache rate from models.dev, then the input rate", async () => {
    configRows = [{ pricing: { inputPerMillion: 1, outputPerMillion: 2 } }]
    const result = await resolvePricingRates({ tenantId: TENANT, providerId: "anthropic", modelId: "claude-x" })
    expect(result.source).toBe("admin_override")
    expect(result.rates).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 2,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 1,
    })
  })

  it("keeps an explicit admin cache rate of zero", async () => {
    configRows = [
      { pricing: { inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0, cacheWritePerMillion: 0 } },
    ]
    const result = await resolvePricingRates({ tenantId: TENANT, providerId: "anthropic", modelId: "claude-x" })
    expect(result.rates?.cacheReadPerMillion).toBe(0)
    expect(result.rates?.cacheWritePerMillion).toBe(0)
  })

  it("prices per-message cost with the same resolver", async () => {
    const cost = await resolveMessageCostMicroCents({
      pricing: { inputPerMillion: 10, outputPerMillion: 20 },
      providerId: "anthropic",
      modelId: "claude-x",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 1_000_000,
    })
    expect(cost).toBe(30_000_000)
  })

  it("falls back to models.dev when no override is set", async () => {
    configRows = [{ pricing: {} }]
    const result = await resolvePricingRates({ tenantId: TENANT, providerId: "anthropic", modelId: "claude-x" })
    expect(result.source).toBe("models_dev")
    expect(result.rates).toEqual({
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3,
    })
  })

  it("values a model with no override from the catalogue", async () => {
    configRows = [{ pricing: null }]
    const result = await resolvePricingRates({ tenantId: TENANT, providerId: "anthropic", modelId: "claude-x" })
    expect(result.source).toBe("models_dev")
    expect(result.rates?.inputPerMillion).toBe(3)
  })

  it("falls back to the known embedding table when models.dev has no entry", async () => {
    const result = await resolvePricingRates({
      tenantId: TENANT,
      providerId: "openai",
      modelId: "text-embedding-3-small",
    })
    expect(result).toEqual({
      source: "known_embedding",
      rates: { inputPerMillion: 0.02, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 },
    })
  })

  it("returns no rates for an unknown model", async () => {
    const result = await resolvePricingRates({ tenantId: TENANT, providerId: "anthropic", modelId: "unknown" })
    expect(result).toEqual({ rates: null, source: "none" })
  })

  it("prices with the fallback and never double-charges cache reads", async () => {
    const cost = await resolveUsageCostMicroCents({
      tenantId: TENANT,
      providerId: "anthropic",
      modelId: "claude-x",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 1_000_000,
    })
    expect(cost).toBe(30_000_000)
  })
})

describe("catalogueRatesFrom", () => {
  const data = {
    openai: { models: { "text-embedding-3-small": { cost: { input: 0.03, output: 0 } } } },
    togetherai: { models: { "llama-x": { cost: { input: 1, output: 2 } } } },
  }

  it("prefers models.dev over the known embedding table", () => {
    expect(catalogueRatesFrom(data, "openai", "text-embedding-3-small")).toEqual({
      source: "models_dev",
      rates: {
        inputPerMillion: 0.03,
        outputPerMillion: 0,
        cacheReadPerMillion: undefined,
        cacheWritePerMillion: undefined,
      },
    })
  })

  it("matches the normalised provider id", () => {
    expect(catalogueRatesFrom(data, "together", "llama-x")?.source).toBe("models_dev")
  })

  it("uses the known embedding table only when models.dev has no entry", () => {
    expect(catalogueRatesFrom(data, "openai", "text-embedding-3-large")?.source).toBe("known_embedding")
    expect(catalogueRatesFrom(null, "openai", "text-embedding-3-large")?.source).toBe("known_embedding")
  })

  it("answers null for a model in neither source", () => {
    expect(catalogueRatesFrom(data, "openai", "gpt-unknown")).toBeNull()
    expect(catalogueRatesFrom(null, "openai", "gpt-unknown")).toBeNull()
  })
})

describe("resolveRatesFromCatalogue", () => {
  const catalogue = {
    source: "models_dev" as const,
    rates: { inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3, cacheWritePerMillion: undefined },
  }

  it("uses an override and fills only its omitted cache rates from the catalogue", () => {
    expect(resolveRatesFromCatalogue({ inputPerMillion: 1, outputPerMillion: 2 }, catalogue)).toEqual({
      source: "admin_override",
      rates: { inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.3, cacheWritePerMillion: 1 },
    })
  })

  it("keeps an all-zero override as an explicitly free model", () => {
    const free = { inputPerMillion: 0, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 }
    expect(resolveRatesFromCatalogue(free, catalogue)).toEqual({ source: "admin_override", rates: free })
  })

  it("uses the catalogue when there is no override, and reports none when neither applies", () => {
    expect(resolveRatesFromCatalogue(null, catalogue)).toEqual({
      source: "models_dev",
      rates: { inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3, cacheWritePerMillion: 3 },
    })
    expect(resolveRatesFromCatalogue(null, null)).toEqual({ source: "none", rates: null })
  })
})
