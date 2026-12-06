import { z } from "zod"
import {
  listPricePerTokenBenchmarks,
  listPricePerTokenModels,
  PRICE_PER_TOKEN_BENCHMARK_MAX_LIMIT,
  PRICE_PER_TOKEN_CATALOG_MAX_LIMIT,
  PricePerTokenBenchmarksPayloadSchema,
  PricePerTokenCatalogModelSchema,
} from "#lib/server/price-per-token-catalog.ts"
import {
  comparePricePerTokenProviders,
  CompareProviderRowSchema,
  listPricePerTokenEndpointModels,
  PRICE_PER_TOKEN_ENDPOINT_MODEL_MAX_LIMIT,
  PricePerTokenEndpointModelSchema,
} from "#lib/server/price-per-token-endpoints.ts"
import { readMarketData, refreshMarketData } from "#lib/server/market-intelligence-cache.ts"

export type MarketDataset =
  | { readonly dataset: "models" }
  | { readonly dataset: "benchmarks"; readonly benchmark: string }
  | { readonly dataset: "author_models"; readonly author: string }
  | { readonly dataset: "endpoint_models"; readonly endpoint: string }
  | { readonly dataset: "provider_comparison"; readonly slug: string }

const CatalogModels = z.array(PricePerTokenCatalogModelSchema)
const EndpointModels = z.array(PricePerTokenEndpointModelSchema)
const ProviderComparison = z.object({
  modelName: z.string(),
  slug: z.string(),
  providers: z.array(CompareProviderRowSchema),
})

export function marketDatasetKey(request: MarketDataset): string {
  switch (request.dataset) {
    case "models":
      return "models"
    case "benchmarks":
      return `benchmarks:${request.benchmark}`
    case "author_models":
      return `author_models:${request.author.toLowerCase()}`
    case "endpoint_models":
      return `endpoint_models:${request.endpoint}`
    case "provider_comparison":
      return `provider_comparison:${request.slug.toLowerCase()}`
  }
}

function fetcherFor(tenantId: string, request: MarketDataset): () => Promise<unknown> {
  switch (request.dataset) {
    case "models":
      return () => listPricePerTokenModels({ tenantId, limit: PRICE_PER_TOKEN_CATALOG_MAX_LIMIT })
    case "benchmarks":
      return () =>
        listPricePerTokenBenchmarks({
          tenantId,
          benchmark: request.benchmark,
          limit: PRICE_PER_TOKEN_BENCHMARK_MAX_LIMIT,
        })
    case "author_models":
      return () =>
        listPricePerTokenModels({ tenantId, author: request.author, limit: PRICE_PER_TOKEN_CATALOG_MAX_LIMIT })
    case "endpoint_models":
      return () =>
        listPricePerTokenEndpointModels({
          tenantId,
          endpoint: request.endpoint,
          limit: PRICE_PER_TOKEN_ENDPOINT_MODEL_MAX_LIMIT,
        })
    case "provider_comparison":
      return () => comparePricePerTokenProviders({ tenantId, slug: request.slug })
  }
}

export function refreshMarketDataset(tenantId: string, request: MarketDataset) {
  return refreshMarketData(tenantId, marketDatasetKey(request), fetcherFor(tenantId, request))
}

export function readModels(tenantId: string) {
  return readMarketData(tenantId, marketDatasetKey({ dataset: "models" }), CatalogModels)
}

export function readAuthorModels(tenantId: string, author: string) {
  return readMarketData(tenantId, marketDatasetKey({ dataset: "author_models", author }), CatalogModels)
}

export function readBenchmarks(tenantId: string, benchmark: string) {
  return readMarketData(
    tenantId,
    marketDatasetKey({ dataset: "benchmarks", benchmark }),
    PricePerTokenBenchmarksPayloadSchema,
  )
}

export function readEndpointModels(tenantId: string, endpoint: string) {
  return readMarketData(tenantId, marketDatasetKey({ dataset: "endpoint_models", endpoint }), EndpointModels)
}

export function readProviderComparison(tenantId: string, slug: string) {
  return readMarketData(tenantId, marketDatasetKey({ dataset: "provider_comparison", slug }), ProviderComparison)
}
