import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import { ConfigTransform } from "@vindcom/platform-core/config/config-transform"
import { calculateCostMicroCents } from "#lib/server/usage-cost.ts"
import { findModelInfo, getModelsDevData, type ModelsDevData } from "#lib/server/models-dev.ts"
import { lookupKnownEmbeddingRates } from "#lib/server/known-embedding-pricing.ts"

export interface PricingRates {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number
  cacheWritePerMillion: number
}

export type CatalogueSource = "models_dev" | "known_embedding"

export type PricingSource = "admin_override" | CatalogueSource | "none"

function finiteRate(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

export interface PartialPricingRates {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number | undefined
  cacheWritePerMillion: number | undefined
}

function adminOverridePartial(pricing: unknown): PartialPricingRates | null {
  if (!pricing || typeof pricing !== "object") return null
  const record = pricing as Record<string, unknown>
  const input = finiteRate(record.inputPerMillion) ?? finiteRate(record.input)
  const output = finiteRate(record.outputPerMillion) ?? finiteRate(record.output)
  if (input === undefined || output === undefined) return null
  return {
    inputPerMillion: input ?? 0,
    outputPerMillion: output ?? 0,
    cacheReadPerMillion: finiteRate(record.cacheReadPerMillion) ?? finiteRate(record.cache_read),
    cacheWritePerMillion: finiteRate(record.cacheWritePerMillion) ?? finiteRate(record.cache_write),
  }
}

type ModelsDevCost = { input: number; output: number; cache_read?: number; cache_write?: number } | undefined

function modelsDevPartial(cost: ModelsDevCost): PartialPricingRates | null {
  if (!cost) return null
  const input = finiteRate(cost.input)
  const output = finiteRate(cost.output)
  if (input === undefined || output === undefined) return null
  return {
    inputPerMillion: input ?? 0,
    outputPerMillion: output ?? 0,
    cacheReadPerMillion: finiteRate(cost.cache_read),
    cacheWritePerMillion: finiteRate(cost.cache_write),
  }
}

export function completeCacheRates(primary: PartialPricingRates, catalog: PartialPricingRates | null): PricingRates {
  return {
    inputPerMillion: primary.inputPerMillion,
    outputPerMillion: primary.outputPerMillion,
    cacheReadPerMillion: primary.cacheReadPerMillion ?? catalog?.cacheReadPerMillion ?? primary.inputPerMillion,
    cacheWritePerMillion: primary.cacheWritePerMillion ?? catalog?.cacheWritePerMillion ?? primary.inputPerMillion,
  }
}

export function adminOverrideRates(pricing: unknown, catalog: PartialPricingRates | null = null): PricingRates | null {
  const partial = adminOverridePartial(pricing)
  return partial ? completeCacheRates(partial, catalog) : null
}

export type CatalogueRates = { rates: PartialPricingRates; source: CatalogueSource }

function modelsDevCatalogueRates(data: ModelsDevData, providerId: string, modelId: string): PartialPricingRates | null {
  const candidates = [providerId, ConfigTransform.normalizeProviderId(providerId)]
  for (const candidate of candidates) {
    const rates = modelsDevPartial(findModelInfo(data, candidate, modelId)?.cost)
    if (rates) return rates
  }
  return null
}

export function catalogueRatesFrom(
  data: ModelsDevData | null,
  providerId: string,
  modelId: string,
): CatalogueRates | null {
  const modelsDev = data ? modelsDevCatalogueRates(data, providerId, modelId) : null
  if (modelsDev) return { rates: modelsDev, source: "models_dev" }
  const embedding = lookupKnownEmbeddingRates(modelId)
  return embedding ? { rates: embedding, source: "known_embedding" } : null
}

async function lookupCatalogueRates(providerId: string, modelId: string): Promise<CatalogueRates | null> {
  try {
    return catalogueRatesFrom(await getModelsDevData(), providerId, modelId)
  } catch {
    return catalogueRatesFrom(null, providerId, modelId)
  }
}

export type ResolvedPricing = { rates: PricingRates | null; source: PricingSource }

export function resolveRatesFromCatalogue(pricing: unknown, catalogue: CatalogueRates | null): ResolvedPricing {
  const override = adminOverridePartial(pricing)
  if (override) return { rates: completeCacheRates(override, catalogue?.rates ?? null), source: "admin_override" }
  if (catalogue) return { rates: completeCacheRates(catalogue.rates, null), source: catalogue.source }
  return { rates: null, source: "none" }
}

export async function resolveRatesForPricing(input: {
  pricing: unknown
  providerId: string
  modelId: string
}): Promise<ResolvedPricing> {
  const override = adminOverridePartial(input.pricing)
  const needsCatalogue =
    !override || override.cacheReadPerMillion === undefined || override.cacheWritePerMillion === undefined
  const catalogue = needsCatalogue ? await lookupCatalogueRates(input.providerId, input.modelId) : null
  return resolveRatesFromCatalogue(input.pricing, catalogue)
}

export async function resolvePricingRates(input: {
  tenantId: string
  providerId: string
  modelId: string
}): Promise<ResolvedPricing> {
  const [config] = await db()
    .select({ pricing: llmConfigTable.pricing })
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, input.tenantId),
        eq(llmConfigTable.providerId, input.providerId),
        eq(llmConfigTable.modelId, input.modelId),
      ),
    )
    .limit(1)

  return resolveRatesForPricing({ pricing: config?.pricing, providerId: input.providerId, modelId: input.modelId })
}

export function costFromRates(
  rates: PricingRates | null,
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number },
): number {
  return calculateCostMicroCents(
    rates ? { ...rates } : null,
    usage.inputTokens,
    usage.outputTokens,
    usage.cacheReadTokens,
    usage.cacheWriteTokens,
  )
}

export type UsageValuation = {
  costMicroCents: number
  pricingStatus: "priced" | "free" | "unpriced"
  pricingSource: PricingSource
  pricingRates: PricingRates | null
  currency: "USD"
}

export function valueUsage(
  rates: PricingRates | null,
  source: PricingSource,
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number },
): UsageValuation {
  const calculated = costFromRates(rates, usage)
  const safelyPriced = rates !== null && Number.isSafeInteger(calculated) && calculated >= 0
  return {
    costMicroCents: safelyPriced ? calculated : 0,
    pricingStatus: !safelyPriced ? "unpriced" : Object.values(rates!).every((rate) => rate === 0) ? "free" : "priced",
    pricingSource: source,
    pricingRates: rates ? { ...rates } : null,
    currency: "USD",
  }
}

export async function resolveUsageValuation(input: {
  tenantId: string
  providerId: string
  modelId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}): Promise<UsageValuation> {
  const { rates, source } = await resolvePricingRates(input)
  return valueUsage(rates, source, input)
}

export async function resolveMessageCostMicroCents(input: {
  pricing: unknown
  providerId: string
  modelId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}): Promise<number> {
  const { rates } = await resolveRatesForPricing(input)
  return costFromRates(rates, input)
}

export async function resolveUsageCostMicroCents(input: {
  tenantId: string
  providerId: string
  modelId: string
  inputTokens: number
  outputTokens: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}): Promise<number> {
  const { rates } = await resolvePricingRates(input)
  return costFromRates(rates, input)
}
