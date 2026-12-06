import { z } from "zod"
import { errorCodeOf } from "@vindcom/platform-core/http/error-body"
import { dataOf } from "@vindcom/platform-core/gateway-api/envelope"
import { consoleFetch } from "#lib/console-fetch.ts"

export const CatalogModel = z.object({
  slug: z.string(),
  author_name: z.string().nullable().optional(),
  model_name: z.string().nullable().optional(),
  context_length: z.number().nullable().optional(),
  supports_vision: z.boolean().nullable().optional(),
  supports_reasoning: z.boolean().nullable().optional(),
  tokens_per_second: z.number().nullable().optional(),
  time_to_first_token: z.number().nullable().optional(),
  input_per_1m: z.number().nullable().optional(),
  output_per_1m: z.number().nullable().optional(),
})
export type CatalogModel = z.infer<typeof CatalogModel>

export const BenchmarkResult = z.object({
  slug: z.string(),
  author_name: z.string().nullable().optional(),
  model_name: z.string().nullable().optional(),
  benchmark_coding: z.number().nullable().optional(),
  benchmark_intelligence: z.number().nullable().optional(),
  benchmark_math: z.number().nullable().optional(),
  benchmark_aider: z.number().nullable().optional(),
  benchmark_livecodebench: z.number().nullable().optional(),
  benchmark_mmlu_pro: z.number().nullable().optional(),
  benchmark_gpqa: z.number().nullable().optional(),
  benchmark_math_hard: z.number().nullable().optional(),
})
export type BenchmarkResult = z.infer<typeof BenchmarkResult>

export const ApiEndpoint = z.object({ slug: z.string(), label: z.string() })
export type ApiEndpoint = z.infer<typeof ApiEndpoint>

export const EndpointModel = z.object({
  slug: z.string(),
  model_name: z.string().nullable().optional(),
  input_per_1m: z.number().nullable().optional(),
  output_per_1m: z.number().nullable().optional(),
  pricing_source: z.string().nullable().optional(),
  context_length: z.number().nullable().optional(),
  supports_vision: z.boolean().nullable().optional(),
  supports_reasoning: z.boolean().nullable().optional(),
  tokens_per_second: z.number().nullable().optional(),
})
export type EndpointModel = z.infer<typeof EndpointModel>

export const HostProvider = z.object({
  provider: z.string(),
  provider_slug: z.string(),
  type: z.string().nullable().optional(),
  input_per_1m: z.number().nullable().optional(),
  output_per_1m: z.number().nullable().optional(),
  cache_read_per_1m: z.number().nullable().optional(),
  cache_write_per_1m: z.number().nullable().optional(),
})
export type HostProvider = z.infer<typeof HostProvider>

export const ModelsReply = z.object({ models: z.array(CatalogModel), fetchedAt: z.string() })
export const BenchmarksReply = z.object({ results: z.array(BenchmarkResult), fetchedAt: z.string() })
export const EndpointsReply = z.object({ endpoints: z.array(ApiEndpoint) })
export const EndpointModelsReply = z.object({ models: z.array(EndpointModel) })
export const ComparisonReply = z.object({ modelName: z.string(), providers: z.array(HostProvider) })

export type MarketRefreshRequest =
  | { readonly dataset: "models" }
  | { readonly dataset: "benchmarks"; readonly benchmark: string }
  | { readonly dataset: "author_models"; readonly author: string }
  | { readonly dataset: "endpoint_models"; readonly endpoint: string }
  | { readonly dataset: "provider_comparison"; readonly slug: string }

export type MarketRead<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly body: unknown }

export const MARKET_INTELLIGENCE_NOT_LOADED = "market_intelligence_not_loaded"

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

type RawReply = { readonly ok: boolean; readonly body: unknown }

async function rawReply(response: Response): Promise<RawReply> {
  return { ok: response.ok, body: await response.json().catch(() => ({})) }
}

function parsedReply<T>(reply: RawReply, schema: z.ZodType<T>): MarketRead<T> {
  if (!reply.ok) return { ok: false, body: reply.body }
  const parsed = dataOf(schema).safeParse(reply.body)
  return parsed.success ? { ok: true, data: parsed.data.data } : { ok: false, body: {} }
}

export async function refreshMarketData(
  request: MarketRefreshRequest,
  fetcher: Fetcher = consoleFetch,
): Promise<RawReply> {
  const response = await fetcher("/api/v1/market-intelligence/refreshes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  })
  return rawReply(response)
}

export async function readMarketData<T>(
  path: string,
  schema: z.ZodType<T>,
  refresh: MarketRefreshRequest | null,
  fetcher: Fetcher = consoleFetch,
): Promise<MarketRead<T>> {
  const first = await rawReply(await fetcher(path))
  if (first.ok || refresh === null || errorCodeOf(first.body) !== MARKET_INTELLIGENCE_NOT_LOADED) {
    return parsedReply(first, schema)
  }
  const refreshed = await refreshMarketData(refresh, fetcher)
  if (!refreshed.ok) return { ok: false, body: first.body }
  return parsedReply(await rawReply(await fetcher(path)), schema)
}
