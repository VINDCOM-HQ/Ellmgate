import { z } from "zod"

const Price = z.number().finite().nonnegative()
const TokenCount = z.number().int().nonnegative()
const Modality = z.enum(["text", "audio", "image", "video", "pdf"])

const TieredCostSchema = z.object({
  input: Price,
  output: Price,
  cache_read: Price.optional(),
  cache_write: Price.optional(),
})

const OptionalText = z.string().optional().catch(undefined)
const OptionalFlag = z.boolean().optional().catch(undefined)
const ExperimentalFlag = z
  .unknown()
  .transform((value) => value === true)
  .optional()

const ModelInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  family: OptionalText,
  knowledge: OptionalText,
  open_weights: OptionalFlag,
  release_date: OptionalText,
  reasoning: OptionalFlag,
  tool_call: OptionalFlag,
  experimental: ExperimentalFlag,
  status: z.enum(["alpha", "beta", "deprecated"]).optional().catch(undefined),
  cost: TieredCostSchema.extend({ context_over_200k: TieredCostSchema.optional() }).optional(),
  limit: z.object({ context: TokenCount, input: TokenCount.optional(), output: TokenCount }).optional(),
  modalities: z
    .object({ input: z.array(Modality), output: z.array(Modality) })
    .optional()
    .catch(undefined),
})

const ProviderShellSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  api: z.string().optional(),
  npm: z.string().optional(),
  env: z.array(z.string()).optional(),
  models: z.record(z.string(), z.unknown()),
})

const CatalogueShellSchema = z.record(z.string(), z.unknown())

export type ModelInfo = z.infer<typeof ModelInfoSchema>

export type ProviderInfo = Omit<z.infer<typeof ProviderShellSchema>, "models"> & {
  models: Record<string, ModelInfo>
}

export type ModelsDevData = Record<string, ProviderInfo>

function parseModels(raw: Record<string, unknown>): Record<string, ModelInfo> {
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]) => {
      const parsed = ModelInfoSchema.safeParse(value)
      return parsed.success ? [[key, parsed.data] as const] : []
    }),
  )
}

function parseProvider(raw: unknown): ProviderInfo | null {
  const parsed = ProviderShellSchema.safeParse(raw)
  if (!parsed.success) return null
  return { ...parsed.data, models: parseModels(parsed.data.models) }
}

export function parseModelsDevCatalogue(raw: unknown): ModelsDevData | null {
  const shell = CatalogueShellSchema.safeParse(raw)
  if (!shell.success || Array.isArray(raw)) return null
  const providers = Object.entries(shell.data).flatMap(([key, value]) => {
    const provider = parseProvider(value)
    return provider ? [[key, provider] as const] : []
  })
  return providers.length === 0 ? null : Object.fromEntries(providers)
}
