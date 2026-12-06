import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { extractMcpToolText, McpJsonRpcClient } from "#lib/server/mcp-jsonrpc-client.ts"
import { getPricePerTokenAvailability, resolvePricePerTokenEndpoint } from "#lib/server/price-per-token-connection.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { marketIntelligenceUnavailable } from "#lib/server/price-per-token-errors.ts"

export const PRICE_PER_TOKEN_BENCHMARK_KEYS = [
  "intelligence",
  "coding",
  "math",
  "aider",
  "livecodebench",
  "mmlu_pro",
  "gpqa",
  "math_hard",
] as const

export type PricePerTokenBenchmarkKey = (typeof PRICE_PER_TOKEN_BENCHMARK_KEYS)[number]

export const PricePerTokenCatalogModelSchema = z.object({
  slug: z.string().min(1),
  author_name: z.string().nullable().optional(),
  model_name: z.string().nullable().optional(),
  context_length: z.number().nullable().optional(),
  supports_vision: z.boolean().nullable().optional(),
  supports_reasoning: z.boolean().nullable().optional(),
  supports_tool_calls: z.boolean().nullable().optional(),
  tokens_per_second: z.number().nullable().optional(),
  time_to_first_token: z.number().nullable().optional(),
  input_per_1m: z.number().nullable().optional(),
  output_per_1m: z.number().nullable().optional(),
})

export type PricePerTokenCatalogModel = z.infer<typeof PricePerTokenCatalogModelSchema>

export const PricePerTokenBenchmarkResultSchema = z.object({
  slug: z.string().min(1),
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

export type PricePerTokenBenchmarkResult = z.infer<typeof PricePerTokenBenchmarkResultSchema>

const BenchmarkInfoSchema = z.object({
  key: z.string().optional(),
  name: z.string(),
  description: z.string().optional(),
})

const BenchmarksResponseSchema = z.object({
  benchmark: BenchmarkInfoSchema,
  available_benchmarks: z.record(z.string(), BenchmarkInfoSchema).optional(),
  results: z.array(PricePerTokenBenchmarkResultSchema),
})

export const PricePerTokenBenchmarksPayloadSchema = z.object({
  benchmark: z.object({ key: z.string(), name: z.string(), description: z.string().optional() }),
  availableBenchmarks: z.record(z.string(), z.object({ name: z.string(), description: z.string().optional() })),
  results: z.array(PricePerTokenBenchmarkResultSchema),
})

export type PricePerTokenBenchmarksPayload = z.infer<typeof PricePerTokenBenchmarksPayloadSchema>

export const PRICE_PER_TOKEN_CATALOG_MAX_LIMIT = 1000
export const PRICE_PER_TOKEN_BENCHMARK_MAX_LIMIT = 200

function clampLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined || Number.isNaN(limit)) return Math.min(max, fallback)
  return Math.min(max, Math.max(1, Math.floor(limit)))
}

export function isPricePerTokenBenchmarkKey(value: string): value is PricePerTokenBenchmarkKey {
  return (PRICE_PER_TOKEN_BENCHMARK_KEYS as readonly string[]).includes(value)
}

export function parsePricePerTokenCatalogModels(raw: unknown): PricePerTokenCatalogModel[] {
  if (!Array.isArray(raw)) {
    throw new ApiError(502, "Price Per Token returned an unexpected catalog shape")
  }
  const models: PricePerTokenCatalogModel[] = []
  for (const entry of raw) {
    const parsed = PricePerTokenCatalogModelSchema.safeParse(entry)
    if (parsed.success) {
      models.push(parsed.data)
    }
  }
  return models
}

export function parsePricePerTokenBenchmarks(raw: unknown): PricePerTokenBenchmarksPayload {
  const parsed = BenchmarksResponseSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ApiError(502, "Price Per Token returned an unexpected benchmarks shape")
  }
  const available: Record<string, { name: string; description?: string }> = {}
  for (const [key, info] of Object.entries(parsed.data.available_benchmarks ?? {})) {
    available[key] = {
      name: info.name,
      ...(info.description ? { description: info.description } : {}),
    }
  }
  return {
    benchmark: {
      key: parsed.data.benchmark.key ?? "",
      name: parsed.data.benchmark.name,
      ...(parsed.data.benchmark.description ? { description: parsed.data.benchmark.description } : {}),
    },
    availableBenchmarks: available,
    results: parsed.data.results,
  }
}

async function requireAvailableMcpClient(tenantId: string, fetchImpl?: typeof fetch): Promise<McpJsonRpcClient> {
  const availability = await getPricePerTokenAvailability(tenantId)
  if (!availability.available) throw marketIntelligenceUnavailable(availability)
  const endpoint = await resolvePricePerTokenEndpoint(tenantId)
  return new McpJsonRpcClient({
    url: endpoint.url,
    headers: {},
    fetchImpl,
  })
}

export async function listPricePerTokenModels(input: {
  tenantId: string
  author?: string
  limit?: number
  fetchImpl?: typeof fetch
}): Promise<PricePerTokenCatalogModel[]> {
  const client = await requireAvailableMcpClient(input.tenantId, input.fetchImpl)
  const args: Record<string, unknown> = {
    limit: clampLimit(input.limit, PRICE_PER_TOKEN_CATALOG_MAX_LIMIT, PRICE_PER_TOKEN_CATALOG_MAX_LIMIT),
  }
  const author = input.author?.trim()
  if (author) {
    args.author = author
  }

  try {
    const result = await client.callTool("get_all_models", args)
    const text = extractMcpToolText(result)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ApiError(502, "Price Per Token returned an invalid catalog response")
    }
    return parsePricePerTokenCatalogModels(parsed)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, "Failed to load Price Per Token catalog")
  }
}

export async function listPricePerTokenBenchmarks(input: {
  tenantId: string
  benchmark: string
  limit?: number
  fetchImpl?: typeof fetch
}): Promise<PricePerTokenBenchmarksPayload> {
  if (!isPricePerTokenBenchmarkKey(input.benchmark)) {
    throw validationError("benchmark", "Unsupported benchmark key")
  }
  const client = await requireAvailableMcpClient(input.tenantId, input.fetchImpl)
  try {
    const result = await client.callTool("get_benchmarks", {
      benchmark: input.benchmark,
      limit: clampLimit(input.limit, 50, PRICE_PER_TOKEN_BENCHMARK_MAX_LIMIT),
    })
    const text = extractMcpToolText(result)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ApiError(502, "Price Per Token returned an invalid benchmarks response")
    }
    return parsePricePerTokenBenchmarks(parsed)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, "Failed to load Price Per Token benchmarks")
  }
}
