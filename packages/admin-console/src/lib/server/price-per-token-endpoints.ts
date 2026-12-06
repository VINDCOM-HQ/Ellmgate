import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { extractMcpToolText, McpJsonRpcClient } from "#lib/server/mcp-jsonrpc-client.ts"
import { getPricePerTokenAvailability, resolvePricePerTokenEndpoint } from "#lib/server/price-per-token-connection.ts"
import { listPricePerTokenModels, PRICE_PER_TOKEN_CATALOG_MAX_LIMIT } from "#lib/server/price-per-token-catalog.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { marketIntelligenceUnavailable } from "#lib/server/price-per-token-errors.ts"

export const PRICE_PER_TOKEN_API_ENDPOINTS = [
  { slug: "amazon-bedrock", label: "Amazon Bedrock" },
  { slug: "azure", label: "Azure OpenAI" },
  { slug: "groq", label: "Groq" },
  { slug: "openrouter", label: "OpenRouter" },
  { slug: "together", label: "Together AI" },
  { slug: "fireworks", label: "Fireworks AI" },
  { slug: "cerebras", label: "Cerebras" },
  { slug: "deepinfra", label: "DeepInfra" },
  { slug: "google-ai-studio", label: "Google AI Studio" },
  { slug: "cloudflare", label: "Cloudflare Workers AI" },
  { slug: "sambanova", label: "SambaNova" },
  { slug: "novita", label: "Novita" },
  { slug: "nebius", label: "Nebius AI" },
  { slug: "parasail", label: "Parasail" },
  { slug: "siliconflow", label: "SiliconFlow" },
  { slug: "baseten", label: "BaseTen" },
  { slug: "gmicloud", label: "GMICloud" },
] as const

export type PricePerTokenApiEndpointSlug = (typeof PRICE_PER_TOKEN_API_ENDPOINTS)[number]["slug"]

export type PricePerTokenApiEndpoint = {
  slug: PricePerTokenApiEndpointSlug
  label: string
}

const CompareModelRowSchema = z.object({
  slug: z.string().min(1),
  name: z.string().nullable().optional(),
  pricing_input: z.number().nullable().optional(),
  pricing_output: z.number().nullable().optional(),
  pricing_source: z.string().nullable().optional(),
  context_length: z.number().nullable().optional(),
  supports_vision: z.boolean().nullable().optional(),
  supports_reasoning: z.boolean().nullable().optional(),
  tokens_per_second: z.number().nullable().optional(),
})

export const PricePerTokenEndpointModelSchema = z.object({
  slug: z.string().min(1),
  model_name: z.string().nullable().optional(),
  input_per_1m: z.number().nullable().optional(),
  output_per_1m: z.number().nullable().optional(),
  pricing_source: z.string().nullable().optional(),
  context_length: z.number().nullable().optional(),
  supports_vision: z.boolean().nullable().optional(),
  supports_reasoning: z.boolean().nullable().optional(),
  tokens_per_second: z.number().nullable().optional(),
})

export type PricePerTokenEndpointModel = z.infer<typeof PricePerTokenEndpointModelSchema>

export const CompareProviderRowSchema = z.object({
  provider: z.string().min(1),
  provider_slug: z.string().min(1),
  type: z.string().nullable().optional(),
  input_per_1m: z.number().nullable().optional(),
  output_per_1m: z.number().nullable().optional(),
  cache_read_per_1m: z.number().nullable().optional(),
  cache_write_per_1m: z.number().nullable().optional(),
  quantization: z.string().nullable().optional(),
})

const CompareProvidersResponseSchema = z.object({
  model: z.string().optional(),
  slug: z.string().min(1),
  providers: z.array(CompareProviderRowSchema),
})

export type PricePerTokenProviderComparison = {
  modelName: string
  slug: string
  providers: Array<z.infer<typeof CompareProviderRowSchema>>
}

export const PRICE_PER_TOKEN_ENDPOINT_MODEL_MAX_LIMIT = 80
const COMPARE_MODELS_CHUNK_SIZE = 20

export function isPricePerTokenApiEndpointSlug(value: string): value is PricePerTokenApiEndpointSlug {
  return PRICE_PER_TOKEN_API_ENDPOINTS.some((entry) => entry.slug === value)
}

export function listPricePerTokenApiEndpoints(): PricePerTokenApiEndpoint[] {
  return PRICE_PER_TOKEN_API_ENDPOINTS.map((entry) => ({
    slug: entry.slug,
    label: entry.label,
  }))
}

export function parseCompareModelsForEndpoint(raw: unknown): PricePerTokenEndpointModel[] {
  if (!Array.isArray(raw)) {
    throw new ApiError(502, "Price Per Token returned an unexpected endpoint catalog shape")
  }
  const models: PricePerTokenEndpointModel[] = []
  for (const entry of raw) {
    const parsed = CompareModelRowSchema.safeParse(entry)
    if (!parsed.success) continue
    if (parsed.data.pricing_input === null || parsed.data.pricing_input === undefined) continue
    if ((parsed.data.pricing_source ?? "").toLowerCase() === "none") continue
    models.push({
      slug: parsed.data.slug,
      model_name: parsed.data.name ?? null,
      input_per_1m: parsed.data.pricing_input,
      output_per_1m: parsed.data.pricing_output ?? null,
      pricing_source: parsed.data.pricing_source ?? null,
      context_length: parsed.data.context_length ?? null,
      supports_vision: parsed.data.supports_vision ?? null,
      supports_reasoning: parsed.data.supports_reasoning ?? null,
      tokens_per_second: parsed.data.tokens_per_second ?? null,
    })
  }
  return models
}

export function parseCompareProvidersPayload(raw: unknown): PricePerTokenProviderComparison {
  const parsed = CompareProvidersResponseSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ApiError(502, "Price Per Token returned an unexpected provider comparison shape")
  }
  return {
    modelName: parsed.data.model ?? parsed.data.slug,
    slug: parsed.data.slug,
    providers: parsed.data.providers,
  }
}

function clampLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined || Number.isNaN(limit)) return Math.min(max, fallback)
  return Math.min(max, Math.max(1, Math.floor(limit)))
}

export function pickEndpointCandidateSlugs(
  catalog: Array<{ slug: string; author_name?: string | null }>,
  max = 200,
): string[] {
  const byAuthor = new Map<string, string[]>()
  for (const model of catalog) {
    const author = (model.author_name ?? "unknown").trim() || "unknown"
    const existing = byAuthor.get(author) ?? []
    if (existing.length < 12) {
      byAuthor.set(author, [...existing, model.slug])
    }
  }

  const preferred = [
    "openai-gpt-4o",
    "openai-gpt-4.1",
    "openai-o3",
    "anthropic-claude-sonnet-4",
    "anthropic-claude-opus-4",
    "anthropic-claude-3.5-haiku",
    "google-gemini-2.5-pro",
    "google-gemini-2.5-flash",
    "meta-llama-llama-4-maverick",
    "meta-llama-llama-3.3-70b-instruct",
    "mistralai-mistral-large-2411",
    "deepseek-deepseek-r1",
    "qwen-qwen3-235b-a22b",
    "xai-grok-3",
  ]

  const selected: string[] = []
  const seen = new Set<string>()
  const push = (slug: string) => {
    if (!slug || seen.has(slug) || selected.length >= max) return
    seen.add(slug)
    selected.push(slug)
  }

  for (const slug of preferred) {
    if (catalog.some((model) => model.slug === slug)) push(slug)
  }

  const authorBuckets = [...byAuthor.values()]
  let index = 0
  let added = true
  while (selected.length < max && added) {
    added = false
    for (const bucket of authorBuckets) {
      if (index < bucket.length) {
        push(bucket[index] ?? "")
        added = true
        if (selected.length >= max) break
      }
    }
    index += 1
  }

  return selected
}

function chunkSlugs(slugs: string[], size: number): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < slugs.length; index += size) {
    chunks.push(slugs.slice(index, index + size))
  }
  return chunks
}

async function requireAvailableMcpClient(tenantId: string, fetchImpl?: typeof fetch): Promise<McpJsonRpcClient> {
  const availability = await getPricePerTokenAvailability(tenantId)
  if (!availability.available) throw marketIntelligenceUnavailable(availability)
  const endpoint = await resolvePricePerTokenEndpoint(tenantId)
  return new McpJsonRpcClient({
    url: endpoint.url,
    headers: {},
    fetchImpl,
    timeoutMs: 30_000,
  })
}

export async function listPricePerTokenEndpointModels(input: {
  tenantId: string
  endpoint: string
  limit?: number
  fetchImpl?: typeof fetch
}): Promise<PricePerTokenEndpointModel[]> {
  if (!isPricePerTokenApiEndpointSlug(input.endpoint)) {
    throw validationError("endpoint", "Unsupported API endpoint")
  }
  const limit = clampLimit(input.limit, 60, PRICE_PER_TOKEN_ENDPOINT_MODEL_MAX_LIMIT)
  const catalog = await listPricePerTokenModels({
    tenantId: input.tenantId,
    limit: Math.min(PRICE_PER_TOKEN_CATALOG_MAX_LIMIT, 300),
    fetchImpl: input.fetchImpl,
  })
  const candidateSlugs = pickEndpointCandidateSlugs(catalog, 200)
  if (candidateSlugs.length === 0) {
    return []
  }

  const client = await requireAvailableMcpClient(input.tenantId, input.fetchImpl)
  const models: PricePerTokenEndpointModel[] = []
  try {
    for (const chunk of chunkSlugs(candidateSlugs, COMPARE_MODELS_CHUNK_SIZE)) {
      const result = await client.callTool("compare_models", {
        slugs: chunk.join(","),
        provider: input.endpoint,
      })
      const text = extractMcpToolText(result)
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new ApiError(502, "Price Per Token returned an invalid endpoint catalog response")
      }
      models.push(...parseCompareModelsForEndpoint(parsed))
      if (models.length >= limit) break
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, "Failed to load Price Per Token endpoint pricing")
  }

  return models
    .slice(0, limit)
    .sort((left, right) => (left.model_name ?? left.slug).localeCompare(right.model_name ?? right.slug))
}

export async function comparePricePerTokenProviders(input: {
  tenantId: string
  slug: string
  fetchImpl?: typeof fetch
}): Promise<PricePerTokenProviderComparison> {
  const slug = input.slug.trim()
  if (!slug || slug.length > 256 || slug.includes("..") || slug.includes("\0")) {
    throw validationError("slug", "Invalid model slug")
  }
  const client = await requireAvailableMcpClient(input.tenantId, input.fetchImpl)
  try {
    const result = await client.callTool("compare_providers", { slug })
    const text = extractMcpToolText(result)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new ApiError(502, "Price Per Token returned an invalid provider comparison response")
    }
    return parseCompareProvidersPayload(parsed)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, "Failed to compare Price Per Token providers")
  }
}
